/**
 * gameScanner.js
 * Detects games installed via Epic Games, Steam, Riot Games, and Microsoft Store.
 * Each detector is fully independent and fault-tolerant.
 */

"use strict";

const fs   = require("fs").promises;
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

// ─── Shared helpers ───────────────────────────────────────────────────────────

/**
 * Decode XML entities such as &amp;, &quot;, &#39;, &lt;, &gt;.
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
 * Check whether a path exists and is accessible.
 * Strips surrounding quotation marks before checking.
 * Returns "verified" | "inaccessible" | "unknown".
 */
async function checkPathStatus(p) {
    const cleaned = cleanPath(p);
    if (!cleaned) return "unknown";
    try {
        await fs.access(cleaned);
        return "verified";
    } catch {
        return "inaccessible";
    }
}

/**
 * Safely read a UTF-8 file; returns null on any error.
 */
async function readTextFile(filePath) {
    try {
        return await fs.readFile(filePath, "utf8");
    } catch {
        return null;
    }
}

/**
 * Format a Unix timestamp (seconds since epoch) into DD/MM/YYYY.
 * Returns "Unknown" for falsy or out-of-range timestamps.
 */
function formatUnixDate(timestamp) {
    if (!timestamp) return "Unknown";
    try {
        const n = Number(timestamp);
        if (!Number.isFinite(n) || n <= 0) return "Unknown";
        const d = new Date(n * 1000);
        if (isNaN(d.getTime())) return "Unknown";
        const year = d.getFullYear();
        if (year < 2000 || year > new Date().getFullYear() + 1) return "Unknown";
        const dd = String(d.getDate()).padStart(2, "0");
        const mm = String(d.getMonth() + 1).padStart(2, "0");
        return `${dd}/${mm}/${year}`;
    } catch {
        return "Unknown";
    }
}

// ─── Epic Games ───────────────────────────────────────────────────────────────

/**
 * Read Epic Games manifest (.item) files from the standard Manifests folder.
 */
async function detectEpicGames() {
    const manifestsDir =
        "C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests";

    const entries = await fs.readdir(manifestsDir).catch(err => {
        if (err.code === "ENOENT") return null;
        throw err;
    });

    if (entries === null) return [];

    const itemFiles = entries.filter(e => e.toLowerCase().endsWith(".item"));
    const games = [];

    for (const file of itemFiles) {
        try {
            const raw = await readTextFile(path.join(manifestsDir, file));
            if (!raw) continue;

            const manifest = JSON.parse(raw);

            if (!manifest.DisplayName || !manifest.InstallLocation) continue;
            if (manifest.bIsIncompleteInstall === true) continue;

            const appName     = manifest.AppName || "";
            const mainGameApp = manifest.MainGameAppName || "";
            const isAddOn     = mainGameApp && mainGameApp !== appName;
            const size        = Number(manifest.InstallSize || 0);

            // Launcher stub detection (e.g. VALORANT Epic wrapper stub)
            const launchCmd  = (manifest.LaunchCommand || "").toLowerCase();
            const launchExe  = (manifest.LaunchExecutable || "").toLowerCase();
            const displayName = decodeXmlEntities(manifest.DisplayName);
            const isStub =
                launchCmd.includes("--thirdparty") ||
                launchCmd.includes("--launch-product") ||
                launchExe === "live.exe" ||
                (displayName.toLowerCase() === "valorant" && size < 150 * 1024 * 1024);

            const cleanedLoc = cleanPath(manifest.InstallLocation);
            const launchExePath = (cleanedLoc && manifest.LaunchExecutable)
                ? cleanPath(path.join(cleanedLoc, manifest.LaunchExecutable))
                : "";

            games.push({
                id:                `epic:${appName || displayName}`,
                name:              displayName,
                epicAppName:       appName,
                mainGameAppName:   isAddOn ? mainGameApp : null,
                isAddOnContent:    isAddOn,
                isLauncherStub:    Boolean(isStub),
                targetProduct:     isStub ? "valorant" : null,
                launcherExecutable: manifest.LaunchExecutable || "",
                executablePaths:   launchExePath ? [launchExePath] : [],
                publisher:         "Epic Games",
                location:          cleanedLoc,
                size,
                // Launcher manifest sizes are estimates unless independently measured
                sizeKind:          size > 0 ? "estimated" : "unknown",
                installDate:       "Unknown",
                version:           manifest.AppVersionString || "Unknown",
                source:            "epic",
                pathStatus:        await checkPathStatus(cleanedLoc)
            });
        } catch (err) {
            console.warn(`[Epic] Failed to parse manifest ${file}:`, err.message);
        }
    }

    return games;
}

// ─── Steam ────────────────────────────────────────────────────────────────────

function extractAllVdfValues(text, key) {
    const regex = new RegExp(`"${key}"\\s+"([^"]*)"`, "gi");
    const results = [];
    let match;
    while ((match = regex.exec(text)) !== null) results.push(match[1]);
    return results;
}

function parseAcfFile(text) {
    const result = {};
    const lineRegex = /^\s*"([^"]+)"\s+"([^"]*)"\s*$/gm;
    let match;
    while ((match = lineRegex.exec(text)) !== null) result[match[1]] = match[2];
    return result;
}

const STEAM_DEPENDENCY_APP_IDS = new Set([
    "228980",  // Steamworks Common Redistributables
    "1826330", // Steam Linux Runtime - Soldier
    "1391110", // Steam Linux Runtime - Sniper
    "1070560", // Steam Linux Runtime
]);

/**
 * Detect all Steam-installed games.
 */
async function detectSteamGames() {
    const vdfCandidates = [
        "C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf"
    ];
    for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
        vdfCandidates.push(`${letter}:\\SteamLibrary\\steamapps\\libraryfolders.vdf`);
        vdfCandidates.push(`${letter}:\\Steam\\steamapps\\libraryfolders.vdf`);
    }

    const steamappsDirs = new Set();
    for (const vdfPath of vdfCandidates) {
        const raw = await readTextFile(vdfPath);
        if (!raw) continue;

        steamappsDirs.add(path.dirname(vdfPath));

        for (const libPath of extractAllVdfValues(raw, "path")) {
            const normalised = cleanPath(libPath.replace(/\\\\/g, "\\"));
            steamappsDirs.add(path.join(normalised, "steamapps"));
        }
    }

    if (steamappsDirs.size === 0) return [];

    const games = [];

    for (const steamappsDir of steamappsDirs) {
        let files;
        try {
            files = await fs.readdir(steamappsDir);
        } catch {
            continue;
        }

        const acfFiles = files.filter(
            f => f.toLowerCase().startsWith("appmanifest_") &&
                 f.toLowerCase().endsWith(".acf")
        );

        for (const acfFile of acfFiles) {
            try {
                const raw = await readTextFile(path.join(steamappsDir, acfFile));
                if (!raw) continue;

                const data   = parseAcfFile(raw);
                const name   = decodeXmlEntities(data["name"]);
                const appId  = data["appid"] || "";
                if (!name) continue;

                const installDir = cleanPath(data["installdir"] || "");
                const location   = installDir
                    ? path.join(steamappsDir, "common", installDir)
                    : steamappsDir;

                const size = Number(data["SizeOnDisk"] || 0);
                const lastUpdatedRaw = data["LastUpdated"];
                const lastUpdated    = formatUnixDate(lastUpdatedRaw);
                const cleanedLoc     = cleanPath(location);

                games.push({
                    id:            `steam:${appId || name}`,
                    name,
                    steamAppId:    appId,
                    isSteamDep:    STEAM_DEPENDENCY_APP_IDS.has(appId),
                    publisher:     "Steam / Valve",
                    location:      cleanedLoc,
                    executablePaths: [],
                    size,
                    // Manifest sizes are estimates unless independently measured
                    sizeKind:      size > 0 ? "estimated" : "unknown",
                    installDate:   "Unknown",
                    lastUpdated,
                    version:       data["buildid"] || "Unknown",
                    source:        "steam",
                    pathStatus:    await checkPathStatus(cleanedLoc)
                });
            } catch (err) {
                console.warn(`[Steam] Failed to parse ${acfFile}:`, err.message);
            }
        }
    }

    return games;
}

// ─── Riot Games ───────────────────────────────────────────────────────────────

const RIOT_NAME_MAP = {
    "VALORANT":          "VALORANT",
    "League of Legends": "League of Legends",
    "TeamfightTactics":  "Teamfight Tactics",
    "LoR":               "Legends of Runeterra",
    "Wild Rift":         "Wild Rift"
};

/**
 * Detect Riot Games installations.
 */
async function detectRiotGames() {
    const riotGamesRoot          = "C:\\Riot Games";
    const riotClientInstallsPath = "C:\\ProgramData\\Riot Games\\RiotClientInstalls.json";
    const riotMetaDataRoot       = "C:\\ProgramData\\Riot Games\\MetaData";

    const hasRiotDir      = await checkPathStatus(riotGamesRoot);
    const hasClientConfig = await checkPathStatus(riotClientInstallsPath);

    if (hasRiotDir === "unknown" && hasClientConfig === "unknown") return [];
    if (hasRiotDir === "inaccessible" && hasClientConfig === "inaccessible") return [];

    const metaMap = new Map();
    if (await checkPathStatus(riotMetaDataRoot) === "verified") {
        try {
            const metaDirs = await fs.readdir(riotMetaDataRoot);
            for (const dir of metaDirs) {
                const dirPath = path.join(riotMetaDataRoot, dir);
                try {
                    const metaFiles = await fs.readdir(dirPath);
                    for (const mFile of metaFiles) {
                        if (!mFile.toLowerCase().endsWith(".json")) continue;
                        const raw = await readTextFile(path.join(dirPath, mFile));
                        if (!raw) continue;
                        try {
                            const meta = JSON.parse(raw);
                            if (meta.id) metaMap.set(meta.id, meta);
                        } catch { /* skip */ }
                    }
                } catch { /* skip */ }
            }
        } catch (err) {
            console.warn("[Riot] Could not read MetaData:", err.message);
        }
    }

    const games = [];

    if (hasRiotDir === "verified") {
        let subDirs;
        try {
            const entries = await fs.readdir(riotGamesRoot, { withFileTypes: true });
            subDirs = entries.filter(e => e.isDirectory()).map(e => e.name);
        } catch {
            subDirs = [];
        }

        for (const dir of subDirs) {
            const gamePath = cleanPath(path.join(riotGamesRoot, dir));

            let version = "Unknown";
            for (const [, meta] of metaMap) {
                if (meta.id && dir.toLowerCase().includes(meta.id.toLowerCase())) {
                    version = meta.patch_version || meta.version || "Unknown";
                    break;
                }
            }

            const valorantLiveExe = cleanPath(path.join(gamePath, "live", "VALORANT.exe"));
            const valorantShippingExe = cleanPath(path.join(gamePath, "live", "ShooterGame", "Binaries", "Win64", "VALORANT-Win64-Shipping.exe"));
            const riotExes = dir.toLowerCase() === "valorant"
                ? [valorantLiveExe, valorantShippingExe]
                : [];

            games.push({
                id:             `riot:${dir.toLowerCase()}`,
                name:           RIOT_NAME_MAP[dir] || dir,
                riotProductId:  dir,
                publisher:      "Riot Games",
                location:       gamePath,
                executablePaths: riotExes,
                size:           0,
                sizeKind:       "unknown",
                installDate:    "Unknown",
                version,
                source:         "riot",
                pathStatus:     await checkPathStatus(gamePath)
            });
        }
    }

    return games;
}

// ─── Microsoft Store / Xbox ───────────────────────────────────────────────────

const MS_SYSTEM_PREFIXES = [
    "Microsoft.NET",
    "Microsoft.VCLibs",
    "Microsoft.UI",
    "Microsoft.WindowsAppRuntime",
    "Microsoft.DesktopAppInstaller",
    "Microsoft.StorePurchaseApp",
    "Microsoft.Windows",
    "Windows.",
    "MicrosoftWindows.",
    "Microsoft.SecHealthUI",
    "Microsoft.BioEnrollment",
    "Microsoft.CredDialogHost",
    "Microsoft.ECApp",
    "Microsoft.LockApp"
];

function parseCNFromPublisher(raw) {
    if (!raw) return "Unknown";
    const m = raw.match(/CN=([^,]+)/i);
    const pub = m ? m[1].trim() : raw;
    return decodeXmlEntities(pub);
}

/**
 * Try to read a human-readable DisplayName and executable path from the AppxManifest.xml inside
 * the package's InstallLocation. Decodes XML entities.
 */
async function readAppxMetadata(installLocation, fallbackName) {
    const cleaned = cleanPath(installLocation);
    if (!cleaned) return { displayName: fallbackName, executablePath: "" };
    try {
        const manifestPath = path.join(cleaned, "AppxManifest.xml");
        const xml = await readTextFile(manifestPath);
        if (!xml) return { displayName: fallbackName, executablePath: "" };

        let displayName = fallbackName;
        const nameMatch = xml.match(/<DisplayName>([^<\r\n]+)<\/DisplayName>/i);
        if (nameMatch) {
            const val = decodeXmlEntities(nameMatch[1].trim());
            if (!val.startsWith("ms-resource:") && !val.startsWith("@{")) {
                displayName = val;
            }
        }

        let executablePath = "";
        const exeMatch = xml.match(/Executable="([^"]+)"/i);
        if (exeMatch) {
            executablePath = cleanPath(path.join(cleaned, exeMatch[1]));
        }

        return { displayName, executablePath };
    } catch {
        return { displayName: fallbackName, executablePath: "" };
    }
}

function packageFamilyName(packageFullName) {
    if (!packageFullName) return packageFullName;
    const parts = packageFullName.split("_");
    if (parts.length < 2) return packageFullName;
    return `${parts[0]}_${parts[parts.length - 1]}`;
}

/**
 * Detect Microsoft Store / Xbox Game Pass packages using Get-StartApps
 * metadata and AppxManifest.xml for human-readable display names.
 */
async function detectMicrosoftStoreGames() {
    const script = `
        $startApps = @{}
        try {
            Get-StartApps | Where-Object { $_.AppID -match '!' } | ForEach-Object {
                $fam = $_.AppID.Split('!')[0]
                if (-not $startApps[$fam]) { $startApps[$fam] = $_.Name }
            }
        } catch {}

        $pkgs = Get-AppxPackage -ErrorAction Stop

        $result = @(
            $pkgs |
            Where-Object { $_.SignatureKind -eq 'Store' } |
            Select-Object Name,
                PackageFullName,
                PackageFamilyName,
                NonRemovable,
                IsFramework,
                IsResourcePackage,
                InstallLocation,
                Publisher,
                Version,
                @{Name="ResolvedName"; Expression={ $startApps[$_.PackageFamilyName] }}
        )

        ConvertTo-Json -InputObject $result -Compress -Depth 3
    `;

    const { stdout, stderr } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { maxBuffer: 10 * 1024 * 1024, windowsHide: true, timeout: 60000 }
    );

    const raw = stdout.trim();
    if (!raw) {
        if (stderr && stderr.trim()) {
            throw new Error(`Get-AppxPackage failed: ${stderr.trim().slice(0, 200)}`);
        }
        return [];
    }

    let data;
    try {
        data = JSON.parse(raw);
    } catch (parseErr) {
        throw new Error(`Failed to parse Get-AppxPackage output: ${parseErr.message}`);
    }

    const packages = Array.isArray(data) ? data : [data];

    const userPackages = packages.filter(pkg => {
        if (!pkg || !pkg.Name) return false;
        return !MS_SYSTEM_PREFIXES.some(prefix => pkg.Name.startsWith(prefix));
    });

    const families = new Map();
    for (const pkg of userPackages) {
        const fam = pkg.PackageFamilyName || packageFamilyName(pkg.PackageFullName) || pkg.Name;
        if (!families.has(fam)) {
            families.set(fam, { rep: pkg, variants: [] });
        }
        families.get(fam).variants.push({
            fullName: pkg.PackageFullName,
            version:  pkg.Version,
            protected: Boolean(pkg.NonRemovable || pkg.IsFramework || pkg.IsResourcePackage)
        });
    }

    const entries = await Promise.all(
        [...families.values()].map(async ({ rep, variants }) => {
            const meta = await readAppxMetadata(rep.InstallLocation, rep.Name);
            let displayName = rep.ResolvedName || meta.displayName;
            displayName = decodeXmlEntities(displayName || rep.Name);

            const cleanedLoc = cleanPath(rep.InstallLocation);
            const pathStatus = await checkPathStatus(cleanedLoc);

            const familyName = rep.PackageFamilyName || packageFamilyName(rep.PackageFullName) || rep.Name;

            return {
                id:              `msstore:${familyName}`,
                name:            displayName,
                packageName:     rep.Name,
                publisher:       parseCNFromPublisher(rep.Publisher),
                location:        cleanedLoc,
                executablePaths: meta.executablePath ? [meta.executablePath] : [],
                size:            0,
                sizeKind:        "unknown",
                installDate:     "Unknown",
                version:         variants[0]?.version || "Unknown",
                variants,
                protected:       variants.some(v=>v.protected),
                source:          "msstore",
                pathStatus
            };
        })
    );

    return entries;
}

// ─── Exports ──────────────────────────────────────────────────────────────────

module.exports = {
    detectEpicGames,
    detectSteamGames,
    detectRiotGames,
    detectMicrosoftStoreGames,
    decodeXmlEntities,
    cleanPath
};
