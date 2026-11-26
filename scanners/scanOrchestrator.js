/**
 * scanOrchestrator.js
 * Runs all scanner phases in sequence, emits progress events, deduplicates,
 * groups add-on content and launcher stubs, and categorises results.
 */

"use strict";

const EventEmitter = require("events");
const path         = require("path");
const { scanInstalledApps, decodeXmlEntities, cleanPath } = require("../appScanner");
const { scanCaches, getFolderSize } = require("../scanner");
const {
    detectEpicGames,
    detectSteamGames,
    detectRiotGames,
    detectMicrosoftStoreGames
} = require("./gameScanner");
const { scanLeftovers } = require("./leftoverScanner");
const { buildCleanupSummary } = require("./recommendationEngine");
const { scanOldPersonalFiles } = require("./personalFileScanner");
const { scanDuplicates, overlaps: duplicateOverlap } = require("./duplicateScanner");

// ─── Classification data ──────────────────────────────────────────────────────

/**
 * Publisher substrings that classify an app as a game.
 */
const GAME_PUBLISHERS = new Set([
    "valve",
    "epic games",
    "riot games",
    "xbox game studios",
    "2k games",
    "2k, inc",
    "ea games",
    "electronic arts",
    "activision",
    "ubisoft",
    "bethesda",
    "blizzard",
    "rockstar",
    "cd projekt",
    "square enix",
    "bandai namco",
    "capcom",
    "sega",
    "warner bros",
    "505 games",
    "paradox",
    "focus home",
    "deep silver",
    "thq nordic",
    "naughty dog",
    "bungie",
    "remedy",
    "coffee stain",
    "devolver",
    "humble",
    "gog",
    "playrion",
    "innersloth",
    "supercell",
    "pubg",
    "mojang"
]);

/**
 * Known game titles and franchises (normalised).
 */
const KNOWN_GAME_NAMES = new Set([
    "onimusha",
    "onimusha way of the sword",
    "minecraft", "minecraft launcher",
    "among us",
    "roblox", "roblox player",
    "genshin impact",
    "honkai star rail",
    "counter-strike", "counter-strike 2",
    "dota 2",
    "team fortress 2",
    "apex legends",
    "fall guys",
    "rocket league",
    "pubg",
    "warframe",
    "path of exile",
    "world of warcraft",
    "hearthstone",
    "overwatch", "overwatch 2",
    "diablo", "diablo iv",
    "call of duty",
    "battlefield",
    "fifa", "ea fc",
    "grand theft auto", "gta",
    "red dead redemption",
    "cyberpunk 2077",
    "witcher",
    "elden ring",
    "dark souls", "bloodborne", "sekiro", "armored core",
    "minecraft dungeons",
    "halo infinite",
    "age of empires",
    "civilization",
    "total war",
    "crusader kings",
    "hearts of iron",
    "stellaris",
    "half-life",
    "portal",
    "left 4 dead",
    "destiny",
    "rainbow six siege",
    "the division",
    "assassin's creed",
    "far cry",
    "forza",
    "need for speed",
    "the sims",
    "cities skylines",
    "stardew valley",
    "terraria",
    "subnautica",
    "no man's sky",
    "satisfactory",
    "factorio",
    "valheim",
    "rust",
    "ark:",
    "dead by daylight",
    "phasmophobia",
    "it takes two",
    "a way out",
    "back 4 blood",
    "outriders",
    "deathloop",
    "returnal",
    "ghostrunner",
    "sifu",
    "nioh",
    "monster hunter",
    "dragon age",
    "mass effect",
    "star wars",
    "batman",
    "spider-man",
    "god of war",
    "resident evil",
    "silent hill",
    "devil may cry",
    "final fantasy",
    "dragon quest",
    "kingdom hearts",
    "tomb raider",
    "hitman",
    "deus ex",
    "metal gear",
    "persona",
    "yakuza",
    "like a dragon",
    "hollow knight",
    "palworld",
    "helldivers",
    "black myth"
]);

/**
 * Repacker keywords — installations from these sources are games.
 */
const REPACK_PATTERN = /\b(dodi|fitgirl|elamigos|repack|repacks|skidrow|codex|empress|razor1911|flt|kaoskrew|plaza|cpm)\b/i;

/**
 * Directories dedicated to games.
 */
const GAME_DIR_PATTERN = /[\\/](games|steamlibrary|epic games|riot games|gog games|dodi-repacks|fitgirl-repacks)[\\/]/i;

/**
 * Names/substrings for entries that belong in Protected System Components.
 */
const SYSTEM_COMPONENT_PATTERNS = [
    // Steam-specific
    /steamworks common redistributables/i,
    /steam linux runtime/i,
    // Epic Online Services (protected dependency)
    /epic online services/i,
    // Microsoft runtimes
    /microsoft visual c\+\+/i,
    /microsoft \.net/i,
    /\.net runtime/i,
    /\.net desktop runtime/i,
    /\.net core/i,
    /windows app runtime/i,
    /vcredist/i,
    // DirectX / GPU
    /directx/i,
    /directx for windows/i,
    // Driver packages
    /driver package/i,
    /nvidia graphics driver/i,
    /amd software/i,
    /intel graphics driver/i,
    // Security
    /riot vanguard/i,
    /easyanticheat/i,
    /battleye/i,
    /punkbuster/i,
    // Generic patterns
    /redistributable/i,
    /runtime/i,
    /framework/i,
    /sdk\b/i,
    /driver$/i,
    /^hp \w+ driver/i,
];

/**
 * Names of game launchers — go to Apps, never Games.
 */
const LAUNCHER_NAMES = new Set([
    "steam",
    "epic games launcher",
    "riot client",
    "ubisoft connect",
    "ea app",
    "battle.net",
    "gog galaxy",
    "xbox",
    "xbox console companion",
    "xbox game bar",
    "playnite",
    "heroic games launcher",
    "blizzard battle.net",
    "origin",
    "ea desktop"
]);

/** Cache entries that must never be offered for deletion */
const PROTECTED_CACHE_NAMES = new Set([
    "DirectX Shader Cache",
    "NVIDIA DirectX Cache",
    "NVIDIA OpenGL Cache"
]);

// ─── Phase definitions ────────────────────────────────────────────────────────

const PHASES = [
    { name: "Registry Apps",                 fn: scanInstalledApps },
    { name: "Caches & Temp",                 fn: scanCaches },
    { name: "Epic Games",                    fn: detectEpicGames },
    { name: "Steam Games",                   fn: detectSteamGames },
    { name: "Riot Games",                    fn: detectRiotGames },
    { name: "Microsoft Store",               fn: detectMicrosoftStoreGames },
    { name: "Leftover Files & Game Caches",  fn: scanLeftovers },
    { name: "Old personal files", fn: scanOldPersonalFiles },
    { name: "Duplicate files & folders", fn: scanDuplicates }
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function normaliseName(name) {
    return decodeXmlEntities(String(name || ""))
        .trim()
        .toLowerCase()
        .replace(/[™®©]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function normalisePath(location) {
    const v = cleanPath(location);
    if (!v || !path.win32.isAbsolute(v)) return "";
    return path.win32.normalize(v).replace(/\\+$/, "").toLowerCase();
}

function isKnown(value) {
    return value !== undefined && value !== null && value !== "" && value !== "Unknown";
}

/**
 * Decide whether an entry is a protected system component.
 */
function isSystemComponent(entry) {
    if (entry.isSteamDep) return true;
    const name = normaliseName(entry.name);
    return SYSTEM_COMPONENT_PATTERNS.some(re => re.test(name));
}

/**
 * Decide whether an entry is a development application.
 */
function isDevelopmentApp(entry) {
    if (entry.isDevelopmentApp) return true;
    const name = normaliseName(entry.name);
    return /roblox studio/i.test(name);
}

/**
 * Decide whether a registry-only entry is a game.
 */
function isGameEntry(entry) {
    const name      = normaliseName(entry.name);
    const publisher = normaliseName(entry.publisher || "");
    const location  = cleanPath(entry.location || "");

    // Exclude development applications like Roblox Studio
    if (isDevelopmentApp(entry)) return false;

    // Check exact name set
    if (KNOWN_GAME_NAMES.has(name)) return true;

    // Partial name match for known franchises
    for (const kn of KNOWN_GAME_NAMES) {
        if (name.startsWith(kn) || name.includes(kn)) return true;
    }

    // Repackers (DODI-Repacks, FitGirl, etc.)
    if (REPACK_PATTERN.test(publisher) || REPACK_PATTERN.test(name)) return true;

    // Publisher check
    for (const kp of GAME_PUBLISHERS) {
        if (publisher.includes(kp)) return true;
    }

    // Installed in dedicated game directory
    if (GAME_DIR_PATTERN.test(location)) return true;

    return false;
}

// ─── Deduplication ────────────────────────────────────────────────────────────

function mergeEntries(a, b) {
    const preferred = (a.source !== "registry") ? a : b;
    const other     = (preferred === a) ? b : a;

    const merged = { ...preferred };

    for (const [key, value] of Object.entries(other)) {
        if (!isKnown(merged[key]) && isKnown(value)) merged[key] = value;
    }

    const preferredSize = Number(preferred.size) || 0;
    const otherSize     = Number(other.size) || 0;
    if (preferredSize > 0) {
        merged.size     = preferredSize;
        merged.sizeKind = preferred.sizeKind || "estimated";
    } else if (otherSize > 0) {
        merged.size     = otherSize;
        merged.sizeKind = other.sizeKind || "estimated";
    } else {
        merged.size     = 0;
        merged.sizeKind = "unknown";
    }

    merged.sources = [...new Set([
        ...(a.sources || [a.source]),
        ...(b.sources || [b.source])
    ].filter(Boolean))];

    const aVersions = a.versions || (isKnown(a.version) ? [a.version] : []);
    const bVersions = b.versions || (isKnown(b.version) ? [b.version] : []);
    const allVersions = [...new Set([...aVersions, ...bVersions])].filter(Boolean);
    if (allVersions.length > 0) merged.versions = allVersions;

    if (a.languageVariants || b.languageVariants) {
        merged.languageVariants = [...new Set([
            ...(a.languageVariants || []),
            ...(b.languageVariants || [])
        ])];
    }

    if (a.records || b.records) {
        merged.records = [
            ...(a.records || []),
            ...(b.records || [])
        ];
    }

    merged.id = preferred.id || other.id || `app:${normaliseName(merged.name)}`;
    merged.executablePaths = [...new Set([
        ...(a.executablePaths || []),
        ...(b.executablePaths || [])
    ].filter(Boolean))];

    return merged;
}

function areDuplicates(a, b) {
    if (a.epicAppName && b.epicAppName && a.epicAppName === b.epicAppName) return true;
    if (a.steamAppId  && b.steamAppId  && a.steamAppId  === b.steamAppId)  return true;

    const nameA = normaliseName(a.name);
    const nameB = normaliseName(b.name);
    if (!nameA || nameA !== nameB) return false;

    // Direct path match
    const locA = normalisePath(a.location);
    const locB = normalisePath(b.location);
    if (locA && locB && locA === locB) return true;

    // Riot /live subfolder mismatch
    if (locA && locB) {
        if (locA === locB + "\\live" || locB === locA + "\\live") return true;
        // Same name across different locations is handled in groupLauncherStubs
        return false;
    }

    if (a.source === "registry" && b.source === "registry") {
        return (
            isKnown(a.version) &&
            a.version === b.version &&
            normaliseName(a.publisher) === normaliseName(b.publisher)
        );
    }

    return false;
}

function deduplicateEntries(entries) {
    const results = [];
    for (const entry of entries) {
        const idx = results.findIndex(existing => areDuplicates(existing, entry));
        if (idx !== -1) {
            results[idx] = mergeEntries(results[idx], entry);
        } else {
            results.push(entry);
        }
    }
    return results;
}

// ─── Launcher stub grouping (e.g. VALORANT Epic wrapper) ─────────────────────

/**
 * Detect launcher stubs (such as Epic Games VALORANT Live.exe wrapper ~72MB)
 * and group them under the main installation (Riot Games VALORANT ~32.68GB)
 * rather than displaying duplicate top-level game entries.
 */
function groupLauncherStubs(entries) {
    const toRemove = new Set();

    for (const stub of entries) {
        if (!stub.isLauncherStub) {
            // Also check for small Epic entries that match a full game elsewhere
            const isSmallEpicStub =
                stub.source === "epic" &&
                normaliseName(stub.name) === "valorant" &&
                (stub.size || 0) < 150 * 1024 * 1024;
            if (!isSmallEpicStub) continue;
        }

        const normStubName = normaliseName(stub.name);
        const mainGame = entries.find(other =>
            other !== stub &&
            normaliseName(other.name) === normStubName &&
            !other.isLauncherStub &&
            (other.source === "riot" || other.source === "registry" || (other.size || 0) > (stub.size || 0))
        );

        if (mainGame) {
            if (!Array.isArray(mainGame.launcherStubs)) {
                mainGame.launcherStubs = [];
            }
            mainGame.launcherStubs.push({
                name:     `${stub.publisher || "Epic Games"} Launcher Stub`,
                size:     stub.size,
                sizeKind: stub.sizeKind,
                location: stub.location,
                source:   stub.source
            });
            toRemove.add(stub);
        }
    }

    return entries.filter(e => !toRemove.has(e));
}

// ─── Epic DLC grouping with shared folder measurement ─────────────────────────

/**
 * Find parent entries in the games list for Epic add-on content entries.
 * When parent and add-on content share the same installation directory,
 * the folder is measured ONCE to avoid double-counting.
 */
async function groupEpicAddOns(entries, measure = getFolderSize) {
    const byEpicId = new Map();
    for (const entry of entries) {
        if (entry.epicAppName) byEpicId.set(entry.epicAppName, entry);
    }

    const toRemove = new Set();
    const measuredFolders = new Map();
    const distinctSizes = new Map();

    for (const entry of entries) {
        if (!entry.isAddOnContent || !entry.mainGameAppName) continue;

        const parent = byEpicId.get(entry.mainGameAppName);
        if (!parent) continue;

        if (!Array.isArray(parent.addOns)) parent.addOns = [];

        const sameFolder = Boolean(normalisePath(parent.location)) && normalisePath(parent.location) === normalisePath(entry.location);

        if (sameFolder && parent.location) {
            const normLoc = normalisePath(parent.location);
            let folderSize = measuredFolders.get(normLoc);
            if (folderSize === undefined) {
                try {
                    folderSize = await measure(cleanPath(parent.location));
                } catch {
                    folderSize = 0;
                }
                measuredFolders.set(normLoc, folderSize);
            }

            if (folderSize > 0) {
                parent.size = folderSize + (distinctSizes.get(parent) || 0);
                parent.sizeKind = distinctSizes.get(parent) ? "estimated" : "verified"; // Measured directly from the shared directory
                parent.sharedFolderMeasured = true;
            }
        } else {
            // Distinct directory
            distinctSizes.set(parent, (distinctSizes.get(parent) || 0) + (entry.size || 0));
            parent.size = (parent.size || 0) + (entry.size || 0);
            parent.sizeKind = "estimated";
        }

        parent.addOns.push({
            name:             entry.name,
            size:             entry.size,
            sizeKind:         entry.sizeKind,
            location:         entry.location,
            version:          entry.version,
            sharedWithParent: sameFolder
        });

        toRemove.add(entry);
    }

    return entries.filter(e => !toRemove.has(e));
}

// ─── Storage double-counting guard ────────────────────────────────────────────

function guardDoubleCount(...categorisedGroups) {
    const claimedPaths = new Map();

    for (const [categoryName, entries] of categorisedGroups) {
        for (const entry of entries) {
            const loc = normalisePath(entry.location || entry.path || "");
            if (!loc) continue;

            if (claimedPaths.has(loc)) {
                if (categoryName === "leftovers") {
                    entry.countedSize = 0;
                    entry._doubleCountNote = "Already counted in " + claimedPaths.get(loc);
                    continue;
                }
                entry._doubleCountNote = `Path also claimed by ${claimedPaths.get(loc)}`;
                entry.size     = 0;
                entry.sizeKind = "unknown";
            } else {
                claimedPaths.set(loc, categoryName);
            }
        }
    }
}

// ─── Main orchestrator ────────────────────────────────────────────────────────

/**
 * Run all scanner phases sequentially, emit progress events, merge/dedup/group
 * results, then emit 'done' with the final categorised result object.
 */
async function runFullScan(emitter, options = {}) {
    const startTime = Date.now();
    const errors    = [];

    let registryApps  = [];
    let caches        = [];
    let epicGames     = [];
    let steamGames    = [];
    let riotGames     = [];
    let msStoreGames  = [];
    let leftoverFiles = [];
    let oldPersonalFiles = [];
    let duplicateGroups = [];

    const phaseResultRefs = [
        r => { registryApps  = r; },
        r => { caches        = r; },
        r => { epicGames     = r; },
        r => { steamGames    = r; },
        r => { riotGames     = r; },
        r => { msStoreGames  = r; },
        r => { leftoverFiles = r; },
        r => { oldPersonalFiles = r; },
        r => { duplicateGroups = r; }
    ];

    for (let i = 0; i < PHASES.length; i++) {
        const phase = PHASES[i];
        emitter.emit("phase-start", { phase: phase.name, index: i, total: PHASES.length });

        let phaseResult = [];
        let phaseError  = null;

        try {
            const phaseContext = {
                knownApps: [
                    ...registryApps,
                    ...epicGames,
                    ...steamGames,
                    ...riotGames,
                    ...msStoreGames
                ],
                steamGames,
                epicGames,
                riotGames,
                existingCaches: caches,
                usageData: options.usageData || {},
                leftoverHistory: options.leftoverHistory || {},
                inventoryComplete: !errors.some(e=>["Registry Apps","Epic Games","Steam Games","Riot Games","Microsoft Store"].includes(e.phase)),
                activeIds: options.activeIds || [],
                personalRoots: options.personalRoots || [],
                blockedPaths: options.blockedPaths || [],
                reportIssue: message => errors.push({ phase: phase.name, message })
            };
            phaseResult = await phase.fn(phaseContext);
            if (!Array.isArray(phaseResult)) phaseResult = [];
        } catch (err) {
            phaseError = err.message || String(err);
            console.error(`[Orchestrator] Phase "${phase.name}" failed:`, err.message);
            errors.push({ phase: phase.name, message: phaseError });
        }

        phaseResultRefs[i](phaseResult);

        emitter.emit("phase-done", {
            phase: phase.name,
            count: phaseResult.length,
            ...(phaseError ? { error: phaseError } : {})
        });
    }

    // ── Merge all entries and deduplicate ─────────────────────────────────────
    const allEntries = [
        ...epicGames,
        ...steamGames,
        ...riotGames,
        ...msStoreGames,
        ...registryApps
    ];

    const unique = deduplicateEntries(allEntries);

    // ── Classify entries ──────────────────────────────────────────────────────
    const finalGames      = [];
    const finalApps       = [];
    const finalSysComp    = [];

    for (const entry of unique) {
        const name = normaliseName(entry.name);

        // Protected System Components first (including Epic Online Services)
        if (isSystemComponent(entry)) {
            finalSysComp.push({ ...entry, protected: true });
            continue;
        }

        // Development applications (including Roblox Studio)
        if (isDevelopmentApp(entry)) {
            finalApps.push({
                ...entry,
                appType: "development",
                isDevelopmentApp: true
            });
            continue;
        }

        // Launchers → apps
        if (LAUNCHER_NAMES.has(name)) {
            finalApps.push(entry);
            continue;
        }

        // Dedicated game scanner hit
        const fromGameScanner = ["epic", "steam", "riot"].some(
            s => (entry.sources || [entry.source]).includes(s)
        );

        if (fromGameScanner) {
            finalGames.push(entry);
            continue;
        }

        // Registry-only: classify by name, repacker, folder, or publisher
        if (isGameEntry(entry)) {
            finalGames.push(entry);
        } else {
            finalApps.push(entry);
        }
    }

    // ── Group launcher stubs (e.g. VALORANT Epic wrapper) under main game ─────
    const gamesWithoutStubs = groupLauncherStubs(finalGames);

    // ── Group Epic add-on content under parent games (measure shared folder once)
    const gamesWithGrouping = await groupEpicAddOns(gamesWithoutStubs);

    // ── Sort ──────────────────────────────────────────────────────────────────
    gamesWithGrouping.sort((a, b) => b.size - a.size);
    finalApps.sort((a, b)         => b.size - a.size);
    finalSysComp.sort((a, b)      => b.size - a.size);

    // ── Protect caches ────────────────────────────────────────────────────────
    const finalCaches = caches.map(c => ({
        ...c,
        protected: PROTECTED_CACHE_NAMES.has(c.name),
        sizeKind:  c.sizeKind || "unknown"
    }));

    // ── Guard against double-counting across categories ───────────────────────
    guardDoubleCount(
        ["games",            gamesWithGrouping],
        ["apps",             finalApps],
        ["systemComponents", finalSysComp],
        ["caches",           finalCaches],
        ["leftovers",        leftoverFiles]
    );

    // ── Build result ──────────────────────────────────────────────────────────
    const result = {
        categories: {
            games:            gamesWithGrouping,
            apps:             finalApps,
            caches:           finalCaches,
            systemComponents: finalSysComp,
            leftovers:        leftoverFiles,
            oldPersonalFiles: oldPersonalFiles.filter(i=>!duplicateGroups.some(g=>g.copies.some(c=>duplicateOverlap(c.path,i.path)))),
            duplicateGroups
        },
        errors,
        scanDuration: Date.now() - startTime
    };

    result.cleanupSummary = buildCleanupSummary(result.categories, options.usageData, options.activeIds);
    emitter.emit("done", result);
    return result;
}

module.exports = {
    runFullScan,
    areDuplicates,
    mergeEntries,
    groupEpicAddOns,
    groupLauncherStubs,
    isSystemComponent,
    isDevelopmentApp,
    isGameEntry,
    guardDoubleCount,
    normaliseName,
    normalisePath
};
