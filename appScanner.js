/**
 * appScanner.js
 * Reads installed applications from the Windows Registry via PowerShell.
 * Returns a deduplicated, sorted array of app entries.
 */

"use strict";

const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs").promises;
const path = require("path");

const execFileAsync = promisify(execFile);

/**
 * Decode XML and HTML entities such as &amp;, &quot;, &#39;, etc.
 *
 * @param {string} str
 * @returns {string}
 */
function decodeXmlEntities(str) {
    if (!str || typeof str !== "string") return str || "";
    return str
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Strip surrounding quotes, whitespace, and normalize path.
 *
 * @param {string} p
 * @returns {string}
 */
function cleanPath(p) {
    if (!p || typeof p !== "string") return "";
    return p.trim().replace(/^["']+|["']+$/g, "").trim();
}

/**
 * Extract executable path from a DisplayIcon registry string.
 * e.g. "C:\Program Files\Mozilla Firefox\firefox.exe,0" -> "C:\Program Files\Mozilla Firefox\firefox.exe"
 *
 * @param {string} iconStr
 * @returns {string}
 */
function extractExeFromDisplayIcon(iconStr) {
    if (!iconStr || typeof iconStr !== "string") return "";
    let clean = iconStr.trim().replace(/^["']+|["']+$/g, "").trim();
    clean = clean.replace(/,\s*-?\d+$/, "").trim().replace(/^["']+|["']+$/g, "").trim();
    if (/\.exe$/i.test(clean)) {
        return clean;
    }
    return "";
}

/**
 * Extract language variant tag from app names like "Microsoft Office Home 2024 - en-gb"
 * or "Microsoft Office Professional Plus 2021 (en-us)".
 *
 * @param {string} displayName
 * @returns {{ baseName: string, lang: string|null }}
 */
function extractLanguageVariant(displayName) {
    if (!displayName || typeof displayName !== "string") {
        return { baseName: displayName || "", lang: null };
    }
    const clean = displayName.trim();
    const match = clean.match(/\s+(?:[-–—]\s*|\()([a-zA-Z]{2}(?:-[a-zA-Z]{2,4})?)\)?\s*$/);
    if (match) {
        const baseName = clean.slice(0, match.index).trim();
        const lang = match[1].toLowerCase();
        return { baseName, lang };
    }
    return { baseName: clean, lang: null };
}

/**
 * Convert a raw InstallDate string (YYYYMMDD) to DD/MM/YYYY.
 * Validates the month (01–12) and day (01–31) are plausible calendar values.
 * Returns "Unknown" for missing, malformed, or impossible dates.
 *
 * @param {string|undefined} date — Raw YYYYMMDD string from registry.
 * @returns {string}
 */
function formatInstallDate(date) {
    if (!date || !/^\d{8}$/.test(date)) return "Unknown";

    const year  = Number(date.slice(0, 4));
    const month = Number(date.slice(4, 6));
    const day   = Number(date.slice(6, 8));

    if (month < 1 || month > 12) return "Unknown";
    if (day   < 1 || day   > 31) return "Unknown";
    if (year  < 1990 || year > 2100) return "Unknown";

    const d = new Date(year, month - 1, day);
    if (
        d.getFullYear() !== year  ||
        d.getMonth()    !== month - 1 ||
        d.getDate()     !== day
    ) {
        return "Unknown"; // Date rolled over — invalid calendar date
    }

    const dd = String(day).padStart(2, "0");
    const mm = String(month).padStart(2, "0");
    return `${dd}/${mm}/${year}`;
}

/**
 * Check whether a filesystem path is accessible (exists and is readable).
 * Strips surrounding quotation marks before checking.
 * Returns "verified" | "inaccessible" | "unknown" (when path is empty/blank).
 *
 * @param {string} location
 * @returns {Promise<"verified"|"inaccessible"|"unknown">}
 */
async function checkPathStatus(location) {
    const p = cleanPath(location);
    if (!p) return "unknown";
    try {
        await fs.access(p);
        return "verified";
    } catch {
        return "inaccessible";
    }
}

/**
 * Query registry hives, group related versions and language variants,
 * and return deduplicated entries with stable IDs and verified executable paths.
 *
 * @returns {Promise<Array>}
 */
async function readUninstallRegistrations() {
    const script = `
        [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $paths = @(
            'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
            'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
            'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
        )

        $apps = @(
            Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue |
            Where-Object {
                $_.DisplayName -and $_.SystemComponent -ne 1
            } |
            Select-Object DisplayName,
                DisplayVersion,
                Publisher,
                InstallDate,
                InstallLocation,
                DisplayIcon,
                EstimatedSize,
                PSPath,
                PSChildName,
                WindowsInstaller,
                UninstallString,
                NoRemove
        )

        ConvertTo-Json -InputObject $apps -Depth 3 -Compress
    `;

    const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { maxBuffer: 10 * 1024 * 1024, windowsHide: true, timeout: 60000 }
    );

    const data = JSON.parse(stdout.trim() || "[]");
    return Array.isArray(data) ? data : [data];
}

async function scanInstalledApps() {
    const rawApps = await readUninstallRegistrations();
    // ── Step 1: Exact dedup — same name+version+cleanLocation across hives ─────
    const exactDedup = new Map();
    for (const app of rawApps) {
        const cleanedLoc = cleanPath(app.InstallLocation).toLowerCase();
        const key = [
            (app.DisplayName  || "").trim(),
            (app.DisplayVersion || "").trim(),
            cleanedLoc
        ].join("|");
        if (!exactDedup.has(key)) exactDedup.set(key, {...app, duplicateRegistration:false});
        else exactDedup.get(key).duplicateRegistration=true;
    }
    const apps = [...exactDedup.values()];

    // ── Step 2: Grouping key generator ─────────────────────────────────────────
    function normKey(app) {
        let name = decodeXmlEntities(app.DisplayName || "").trim();

        const isOffice = /microsoft office/i.test(name);
        const { baseName, lang } = extractLanguageVariant(name);
        if (isOffice || lang) {
            name = baseName;
        }

        const normName = name.toLowerCase()
            .replace(/[™®©]/g, "")
            .replace(/\s+\d[\d.]*$/, "")  // strip trailing version numbers
            .replace(/\s+/g, " ")
            .trim();

        const pub = decodeXmlEntities(app.Publisher || "").trim().toLowerCase()
            .replace(/,?\s*(inc|llc|ltd|corp|co|gmbh|s\.a|b\.v|plc)\.?$/i, "")
            .trim();

        return `${normName}|||${pub}`;
    }

    const groups = new Map();
    for (const app of apps) {
        const gk = normKey(app);
        if (!groups.has(gk)) {
            groups.set(gk, { raw: [] });
        }
        groups.get(gk).raw.push(app);
    }

    // ── Step 3: Convert each group into a single consolidated entry ────────────
    const results = [];

    for (const { raw } of groups.values()) {
        raw.sort((a, b) => Number(b.EstimatedSize || 0) - Number(a.EstimatedSize || 0));
        const best = raw[0];

        // Versions
        const versions = [...new Set(
            raw.map(a => a.DisplayVersion).filter(v => v && v.trim())
        )];

        // Language variants
        const languageVariants = [...new Set(
            raw.map(a => extractLanguageVariant(a.DisplayName).lang).filter(Boolean)
        )];

        let displayName = decodeXmlEntities(best.DisplayName);
        if (languageVariants.length > 0) {
            const { baseName } = extractLanguageVariant(displayName);
            displayName = baseName;
        }

        // Install date
        let installDate = "Unknown";
        for (const a of raw) {
            const d = formatInstallDate(a.InstallDate);
            if (d !== "Unknown") { installDate = d; break; }
        }

        // Location
        const location = raw.map(a => cleanPath(a.InstallLocation))
            .filter(l => l.trim())
            .find(Boolean) || "";

        const sizeBytes = Number(best.EstimatedSize || 0) * 1024;

        // Preserve individual records internally
        const records = raw.map(a => ({
            name:        decodeXmlEntities(a.DisplayName),
            version:     a.DisplayVersion || "Unknown",
            location:    cleanPath(a.InstallLocation),
            size:        Number(a.EstimatedSize || 0) * 1024,
            installDate: formatInstallDate(a.InstallDate),
            registryKey: a.PSPath || "",
            publisher: decodeXmlEntities(a.Publisher || "Unknown"),
            noRemove: Number(a.NoRemove)===1,
            duplicateRegistration: a.duplicateRegistration
        }));

        // Detect development applications like Roblox Studio
        const isDevelopmentApp = /roblox studio/i.test(displayName);

        // Extract verified executable paths from DisplayIcon and InstallLocation
        const executablePaths = new Set();
        for (const a of raw) {
            const iconExe = extractExeFromDisplayIcon(a.DisplayIcon);
            if (iconExe) executablePaths.add(iconExe);
        }

        // Generate stable ID
        const stableId = `registry:${normKey(best)}`;

        results.push({
            id:               stableId,
            name:             displayName,
            version:          versions[0] || "Unknown",
            versions,
            languageVariants: languageVariants.length > 0 ? languageVariants : undefined,
            records,
            publisher:        decodeXmlEntities(best.Publisher || "Unknown"),
            installDate,
            location,
            executablePaths:  [...executablePaths],
            pathStatus:       "unknown", // resolved below
            size:             sizeBytes,
            sizeKind:         sizeBytes > 0 ? "estimated" : "unknown",
            lastUsed:         "Unknown",
            source:           "registry",
            instanceCount:    raw.length,
            isDevelopmentApp: isDevelopmentApp || undefined
        });
    }

    // ── Step 4: Verify install paths ──────────────────────────────────────────
    await Promise.all(
        results.map(async entry => {
            entry.pathStatus = await checkPathStatus(entry.location);
        })
    );

    return results.sort((a, b) => b.size - a.size);
}

module.exports = {
    scanInstalledApps,
    readUninstallRegistrations,
    formatInstallDate,
    decodeXmlEntities,
    cleanPath,
    extractLanguageVariant,
    extractExeFromDisplayIcon
};
