/**
 * scanners/activityTracker.js
 *
 * Implements Phase 4 — optional local application activity tracking.
 * - getRunningPaths: queries active processes in the user's session without storing raw process data.
 * - normalizeExecutable: normalizes full executable paths for deterministic comparison.
 * - updateActivity: matches running paths to unique application IDs using verified executable paths,
 *   ignores ambiguous matches, tracks sessions and observed ms without overlapping polls.
 * - loadUsageHistory / saveUsageHistory: persists tracking data inside Electron's userData directory.
 */

"use strict";

const fs   = require("fs").promises;
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

/**
 * Normalise an executable path for reliable comparison.
 * Must be an absolute Windows drive path.
 *
 * @param {string} value
 * @returns {string}
 */
function normalizeExecutable(value) {
    const clean = String(value || "")
        .trim()
        .replace(/^["']+|["']+$/g, "");

    if (!/^[a-z]:[\\/]/i.test(clean)) return "";

    return path.win32.normalize(clean).toLowerCase();
}

/**
 * Query executable paths of running processes in the current user session.
 * Raw process names, PIDs, and command lines are never stored.
 *
 * @returns {Promise<string[]>}
 */
async function getRunningPaths() {
    const script = `
        $ErrorActionPreference = 'Stop'
        [Console]::OutputEncoding =
            [System.Text.UTF8Encoding]::new($false)

        $session = (Get-Process -Id $PID).SessionId

        $paths = @(
            Get-CimInstance Win32_Process -Filter "SessionId = $session" |
            Where-Object { $_.ExecutablePath } |
            Select-Object -ExpandProperty ExecutablePath
        )

        ConvertTo-Json -InputObject $paths -Compress
    `;

    const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
            windowsHide: true,
            timeout: 20000,
            maxBuffer: 5 * 1024 * 1024,
            encoding: "utf8"
        }
    );

    const data = JSON.parse(stdout.trim() || "[]");
    const paths = Array.isArray(data) ? data : [data];

    return paths.map(normalizeExecutable).filter(Boolean);
}

/**
 * Match running process executable paths to application identities.
 *
 * Rules:
 * - Match only using verified full executable paths, never exe names alone.
 * - Ignore ambiguous matches (when multiple apps claim the exact same executable).
 * - Bridge runtime accumulation only when observation is continuous (gap <= 90s).
 * - Increment session count when an application begins a new active observation.
 *
 * @param {Array<{id: string, executablePaths: string[]}>} apps
 * @param {string[]} runningPaths
 * @param {Record<string, {firstSeen?: string, lastSeen?: string, observedSessions?: number, observedMs?: number}>} history
 * @param {{at: number, activeIds: string[]}|null} previous
 * @param {number} now
 * @returns {{history: object, snapshot: {at: number, activeIds: string[]}}}
 */
function updateActivity(
    apps,
    runningPaths,
    history = {},
    previous = null,
    now = Date.now()
) {
    const owners = new Map();

    for (const app of apps) {
        if (!app.id) continue;

        for (const executable of app.executablePaths || []) {
            const exe = normalizeExecutable(executable);
            if (!exe) continue;

            if (!owners.has(exe)) {
                owners.set(exe, new Set());
            }
            owners.get(exe).add(app.id);
        }
    }

    const activeIds = new Set();

    for (const executable of runningPaths) {
        const matches = owners.get(normalizeExecutable(executable));

        // Ignore ambiguous matches.
        if (matches && matches.size === 1) {
            activeIds.add([...matches][0]);
        }
    }

    const updated = Object.assign(Object.create(null), history);

    const gap = previous ? now - previous.at : 0;
    const continuous = previous && gap > 0 && gap <= 90000;

    const previousIds = new Set(continuous ? previous.activeIds : []);

    for (const id of activeIds) {
        const record = {
            firstSeen: new Date(now).toISOString(),
            observedSessions: 0,
            observedMs: 0,
            ...updated[id]
        };

        record.lastSeen = new Date(now).toISOString();

        if (previousIds.has(id)) {
            record.observedMs += gap;
        } else {
            record.observedSessions += 1;
        }

        updated[id] = record;
    }

    return {
        history: updated,
        snapshot: {
            at: now,
            activeIds: [...activeIds]
        }
    };
}

/**
 * Format observed millisecond runtime into a human-readable duration string.
 *
 * @param {number} ms
 * @returns {string}
 */
function formatObservedDuration(ms) {
    if (!ms || ms <= 0) return "< 1m";
    const minutes = Math.floor(ms / 60000);
    if (minutes < 1) return "< 1m";
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    const remainingMins = minutes % 60;
    return `${hours}h ${remainingMins}m`;
}

/**
 * Format an ISO timestamp to DD/MM/YYYY HH:mm.
 *
 * @param {string|undefined} isoString
 * @returns {string}
 */
function formatLastObserved(isoString) {
    if (!isoString) return "Unknown";
    try {
        const d = new Date(isoString);
        if (isNaN(d.getTime())) return "Unknown";
        const dd = String(d.getDate()).padStart(2, "0");
        const mm = String(d.getMonth() + 1).padStart(2, "0");
        const yyyy = d.getFullYear();
        const hh = String(d.getHours()).padStart(2, "0");
        const min = String(d.getMinutes()).padStart(2, "0");
        return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
    } catch {
        return "Unknown";
    }
}

/**
 * Load activity tracking data from usageHistory.json in userData directory.
 *
 * @param {string} userDataPath
 * @returns {Promise<{history: object, protectedAppIds: string[], trackingEnabled: boolean}>}
 */
async function loadUsageHistory(userDataPath) {
    const defaults = {
        history: {},
        protectedAppIds: [],
        trackingEnabled: false
    };

    if (!userDataPath) return defaults;

    const filePath = path.join(userDataPath, "usageHistory.json");

    try {
        const raw = await fs.readFile(filePath, "utf8");
        const parsed = JSON.parse(raw);
        return {
            history: (parsed?.history && typeof parsed.history === "object" && !Array.isArray(parsed.history))
                ? parsed.history
                : {},
            protectedAppIds: Array.isArray(parsed?.protectedAppIds)
                ? parsed.protectedAppIds.filter(id => typeof id === "string")
                : [],
            trackingEnabled: Boolean(parsed?.trackingEnabled)
        };
    } catch (err) {
        if (err.code !== "ENOENT") {
            console.warn("[ActivityTracker] Failed to load usageHistory.json:", err.message);
        }
        return defaults;
    }
}

/**
 * Persist activity history to usageHistory.json inside userData directory.
 * Validates data structure and writes safely.
 *
 * @param {string} userDataPath
 * @param {{history: object, protectedAppIds?: string[], trackingEnabled?: boolean}} data
 */
let writeQueue = Promise.resolve();
async function saveUsageHistory(userDataPath, data) {
    if (!userDataPath) return;

    const filePath = path.join(userDataPath, "usageHistory.json");
    const payload = {
        history: (data?.history && typeof data.history === "object" && !Array.isArray(data.history))
            ? data.history
            : {},
        protectedAppIds: Array.isArray(data?.protectedAppIds)
            ? data.protectedAppIds
            : [],
        trackingEnabled: Boolean(data?.trackingEnabled),
        lastSaved: new Date().toISOString()
    };

    const bytes = JSON.stringify(payload, null, 2);
    const work = writeQueue.catch(() => {}).then(async () => {
        await fs.mkdir(userDataPath, { recursive: true });
        const tempPath = filePath + ".tmp";
        await fs.writeFile(tempPath, bytes, "utf8");
        await fs.rename(tempPath, filePath);
    });
    writeQueue = work;
    return work;
}

module.exports = {
    normalizeExecutable,
    getRunningPaths,
    updateActivity,
    formatObservedDuration,
    formatLastObserved,
    loadUsageHistory,
    saveUsageHistory
};
