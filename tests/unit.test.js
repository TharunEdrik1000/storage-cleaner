/**
 * tests/unit.test.js
 *
 * Unit and regression tests covering:
 *   - Date validation (#9)
 *   - Deduplication logic (#1, #2)
 *   - VALORANT launcher stub grouping (Riot 32.68 GB vs Epic 72.36 MB)
 *   - Fortnite shared folder measurement & add-on grouping
 *   - Epic Online Services as protected dependency & Roblox Studio as development app
 *   - Registry game classification (including Onimusha Way of the Sword by DODI-Repacks)
 *   - Microsoft Office language variants grouping (en-gb, en-us)
 *   - XML entities decoding (&amp;, &quot;, etc.)
 *   - Quotation mark stripping from paths
 *   - Manifest sizes as estimates
 *   - Storage double-count guard
 */

"use strict";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs").promises;

const {
    formatInstallDate,
    decodeXmlEntities,
    cleanPath,
    extractLanguageVariant
} = require("../appScanner");

const {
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
} = require("../scanners/scanOrchestrator");

const {
    normalizeExecutable,
    updateActivity,
    formatObservedDuration,
    formatLastObserved,
    loadUsageHistory,
    saveUsageHistory
} = require("../scanners/activityTracker");

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("formatInstallDate — date validation", () => {
    test("valid date returns DD/MM/YYYY", () => {
        assert.equal(formatInstallDate("20250115"), "15/01/2025");
    });

    test("missing value returns Unknown", () => {
        assert.equal(formatInstallDate(undefined), "Unknown");
        assert.equal(formatInstallDate(""),        "Unknown");
        assert.equal(formatInstallDate(null),      "Unknown");
    });

    test("wrong length returns Unknown", () => {
        assert.equal(formatInstallDate("202501"),     "Unknown");
        assert.equal(formatInstallDate("2025011500"), "Unknown");
    });

    test("invalid month 34 returns Unknown (Discord 01/34/2025 bug)", () => {
        assert.equal(formatInstallDate("20253401"), "Unknown");
    });

    test("month 13 returns Unknown", () => {
        assert.equal(formatInstallDate("20251301"), "Unknown");
    });

    test("month 00 returns Unknown", () => {
        assert.equal(formatInstallDate("20250001"), "Unknown");
    });

    test("day 00 returns Unknown", () => {
        assert.equal(formatInstallDate("20250100"), "Unknown");
    });

    test("day 32 returns Unknown", () => {
        assert.equal(formatInstallDate("20250132"), "Unknown");
    });

    test("29 Feb on non-leap year returns Unknown", () => {
        assert.equal(formatInstallDate("20250229"), "Unknown");
    });

    test("29 Feb on leap year returns valid date", () => {
        assert.equal(formatInstallDate("20240229"), "29/02/2024");
    });

    test("year before 1990 returns Unknown", () => {
        assert.equal(formatInstallDate("19891231"), "Unknown");
    });
});

describe("decodeXmlEntities & cleanPath", () => {
    test("decodes &amp;, &quot;, &apos;, &lt;, &gt;", () => {
        assert.equal(decodeXmlEntities("Tom &amp; Jerry"), "Tom & Jerry");
        assert.equal(decodeXmlEntities("&quot;Hello&quot; &amp; &apos;World&apos;"), '"Hello" & \'World\'');
        assert.equal(decodeXmlEntities("a &lt; b &gt; c"), "a < b > c");
    });

    test("decodes numeric character references", () => {
        assert.equal(decodeXmlEntities("AT&#38;T"), "AT&T");
    });

    test("strips surrounding quotes from paths", () => {
        assert.equal(cleanPath('"C:\\Program Files\\App"'), "C:\\Program Files\\App");
        assert.equal(cleanPath("'C:\\Games\\Title'"), "C:\\Games\\Title");
        assert.equal(cleanPath('  "D:\\Steam\\game.exe"  '), "D:\\Steam\\game.exe");
    });
});

describe("Microsoft Office language variants grouping", () => {
    test("extracts language variant tags from names", () => {
        const gb = extractLanguageVariant("Microsoft Office Home 2024 - en-gb");
        assert.equal(gb.baseName, "Microsoft Office Home 2024");
        assert.equal(gb.lang, "en-gb");

        const us = extractLanguageVariant("Microsoft Office Home 2024 - en-us");
        assert.equal(us.baseName, "Microsoft Office Home 2024");
        assert.equal(us.lang, "en-us");

        const paren = extractLanguageVariant("Microsoft Office 365 (en-us)");
        assert.equal(paren.baseName, "Microsoft Office 365");
        assert.equal(paren.lang, "en-us");
    });
});

describe("VALORANT duplicate pattern regression test", () => {
    test("Epic launcher stub is grouped under main Riot game", () => {
        const riotInstallation = {
            name: "VALORANT",
            publisher: "Riot Games, Inc",
            location: "C:\\Riot Games\\VALORANT",
            size: 35086042112, // ~32.68 GB
            sizeKind: "estimated",
            source: "registry",
            isLauncherStub: false
        };

        const epicStub = {
            name: "VALORANT",
            epicAppName: "602eb4abc8764c87b7f2607a1ef8c18e",
            publisher: "Epic Games",
            location: "C:\\Program Files\\Epic Games\\VALORANT",
            size: 75877616, // ~72.36 MB
            sizeKind: "estimated",
            source: "epic",
            isLauncherStub: true,
            targetProduct: "valorant"
        };

        const result = groupLauncherStubs([riotInstallation, epicStub]);

        // Top level must contain only ONE entry (the main game)
        assert.equal(result.length, 1, "Only one top-level VALORANT remains");
        assert.equal(result[0], riotInstallation);

        // The Epic launcher stub is preserved under main game
        assert.ok(Array.isArray(riotInstallation.launcherStubs));
        assert.equal(riotInstallation.launcherStubs.length, 1);
        assert.equal(riotInstallation.launcherStubs[0].size, 75877616);
        assert.equal(riotInstallation.launcherStubs[0].source, "epic");
    });
});

describe("Fortnite shared folder measurement & add-ons regression test", () => {
    test("shared folder measured once and add-ons grouped without double counting", async () => {
        const parent = {
            name: "Fortnite",
            epicAppName: "Fortnite",
            isAddOnContent: false,
            mainGameAppName: null,
            location: "C:\\Program Files\\Epic Games\\Fortnite",
            size: 39782278162, // 37.05 GB base manifest
            sizeKind: "estimated",
            source: "epic"
        };

        const dlc1 = {
            name: "Fortnite Save the World Content",
            epicAppName: "aa31f9e94e844b299ca757d1d0b97a09",
            isAddOnContent: true,
            mainGameAppName: "Fortnite",
            location: "C:\\Program Files\\Epic Games\\Fortnite", // shares folder
            size: 4591324816, // 4.28 GB
            sizeKind: "estimated",
            source: "epic"
        };

        const dlc2 = {
            name: "LEGOAr Fortnite Content",
            epicAppName: "94bc5ec13f8f438c97fdbef3e9019e27",
            isAddOnContent: true,
            mainGameAppName: "Fortnite",
            location: "C:\\Program Files\\Epic Games\\Fortnite", // shares folder
            size: 9042705781, // 8.42 GB
            sizeKind: "estimated",
            source: "epic"
        };

        let calls = 0;
        const result = await groupEpicAddOns([parent, dlc1, dlc2], async () => { calls++; return 53430000000; });
        assert.equal(calls, 1);
        assert.equal(result[0].size, 53430000000);

        // Top level must have only the parent
        assert.equal(result.length, 1);
        assert.equal(result[0].name, "Fortnite");

        // Add-ons attached
        assert.equal(result[0].addOns.length, 2);
        assert.ok(result[0].addOns[0].sharedWithParent);
        assert.ok(result[0].addOns[1].sharedWithParent);

        // Shared folder measurement flag
        assert.ok(result[0].sharedFolderMeasured);
        assert.equal(result[0].sizeKind, "verified");
    });
});

describe("Protected System Components & Development Applications", () => {
    test("Epic Online Services is treated as a protected dependency", () => {
        assert.ok(isSystemComponent({ name: "Epic Online Services" }));
        assert.ok(isSystemComponent({ name: "Epic Online Services (x64)" }));
    });

    test("Steamworks Common Redistributables is a protected dependency", () => {
        assert.ok(isSystemComponent({ name: "Steamworks Common Redistributables", isSteamDep: true }));
    });

    test("Roblox Studio is a development application, not a game", () => {
        const studio = { name: "Roblox Studio for THARUN EDRIK", publisher: "Roblox Corporation" };
        assert.ok(isDevelopmentApp(studio));
        assert.ok(!isGameEntry(studio), "Roblox Studio must NOT be classified as game");
    });

    test("Roblox Player is classified as a game", () => {
        const player = { name: "Roblox Player for THARUN EDRIK", publisher: "Roblox Corporation" };
        assert.ok(!isDevelopmentApp(player));
        assert.ok(isGameEntry(player), "Roblox Player must be classified as game");
    });
});

describe("Registry-only game classification (including Onimusha & repacks)", () => {
    test("Onimusha Way of the Sword by DODI-Repacks is classified as game", () => {
        const onimusha = {
            name: "Onimusha Way of the Sword",
            publisher: "DODI-Repacks",
            location: "C:\\Program Files (x86)\\DODI-Repacks\\Onimusha Way of the Sword\\"
        };
        assert.ok(isGameEntry(onimusha));
    });

    test("games by repack publisher are classified as games", () => {
        assert.ok(isGameEntry({ name: "Game Title", publisher: "FitGirl Repacks" }));
        assert.ok(isGameEntry({ name: "Another Game", publisher: "ElAmigos" }));
    });

    test("games installed in dedicated game paths are classified as games", () => {
        assert.ok(isGameEntry({ name: "Unknown Title", location: "D:\\Games\\Unknown Title\\" }));
    });
});

describe("guardDoubleCount — storage double-counting", () => {
    test("same path in two categories: second entry gets size=0", () => {
        const game = { location: "C:\\MyGame", size: 5000, sizeKind: "verified" };
        const app  = { location: "C:\\MyGame", size: 5000, sizeKind: "estimated" };

        guardDoubleCount(["games", [game]], ["apps", [app]]);

        assert.equal(game.size, 5000, "First category keeps its size");
        assert.equal(app.size,  0,    "Second category size zeroed");
        assert.equal(app.sizeKind, "unknown");
        assert.ok(app._doubleCountNote.includes("games"));
    });
});

describe("mergeEntries — source priority & versions", () => {
    test("dedicated scanner wins over registry", () => {
        const registry = {
            name: "VALORANT",
            source: "registry",
            size: 100,
            sizeKind: "estimated",
            publisher: "Riot Games",
            location: ""
        };
        const riot = {
            name: "VALORANT",
            source: "riot",
            size: 0,
            sizeKind: "unknown",
            publisher: "Riot Games",
            location: "C:\\Riot Games\\VALORANT"
        };

        const merged = mergeEntries(registry, riot);
        assert.equal(merged.source, "riot");
        assert.equal(merged.location, "C:\\Riot Games\\VALORANT");
        assert.equal(merged.size, 100);
        assert.ok(merged.sources.includes("registry"));
        assert.ok(merged.sources.includes("riot"));
    });
});

describe("Activity Tracker — normalizeExecutable", () => {
    test("normalizes Windows executable path with drive letter", () => {
        const normalized = normalizeExecutable(' "C:\\Program Files\\App\\Game.EXE" ');
        assert.equal(normalized, "c:\\program files\\app\\game.exe");
    });

    test("handles forward slashes", () => {
        const normalized = normalizeExecutable("D:/Games/Riot/VALORANT.exe");
        assert.equal(normalized, "d:\\games\\riot\\valorant.exe");
    });

    test("rejects invalid, relative or non-drive paths", () => {
        assert.equal(normalizeExecutable("game.exe"), "");
        assert.equal(normalizeExecutable("/usr/bin/app"), "");
        assert.equal(normalizeExecutable(""), "");
        assert.equal(normalizeExecutable(null), "");
        assert.equal(normalizeExecutable(undefined), "");
    });
});

describe("Activity Tracker — Process Matching & Ambiguity Guards", () => {
    test("matches running executable path to unique application identity", () => {
        const apps = [
            { id: "app:discord", executablePaths: ["C:\\Users\\User\\AppData\\Local\\Discord\\app.exe"] },
            { id: "steam:570",   executablePaths: ["D:\\SteamLibrary\\steamapps\\common\\dota 2 beta\\game\\bin\\win64\\dota2.exe"] }
        ];

        const running = ["C:\\Users\\User\\AppData\\Local\\Discord\\app.exe"];
        const now = 1000000;

        const { history, snapshot } = updateActivity(apps, running, {}, null, now);

        assert.deepEqual(snapshot.activeIds, ["app:discord"]);
        assert.ok(history["app:discord"]);
        assert.equal(history["app:discord"].observedSessions, 1);
        assert.equal(history["app:discord"].observedMs, 0);
        assert.equal(history["steam:570"], undefined, "Non-running app is not added to history");
    });

    test("leaves unmatched running processes alone and does not match unknown apps", () => {
        const apps = [
            { id: "app:known", executablePaths: ["C:\\Apps\\Known.exe"] }
        ];
        const running = ["C:\\Windows\\System32\\notepad.exe"];

        const { history, snapshot } = updateActivity(apps, running, {}, null, 1000000);

        assert.deepEqual(snapshot.activeIds, []);
        assert.equal(Object.keys(history).length, 0);
    });

    test("ambiguous executables: does not match when multiple apps claim same executable", () => {
        const apps = [
            { id: "app:launcher-a", executablePaths: ["C:\\Shared\\Client.exe"] },
            { id: "app:launcher-b", executablePaths: ["C:\\Shared\\Client.exe"] }
        ];

        const running = ["C:\\Shared\\Client.exe"];
        const { history, snapshot } = updateActivity(apps, running, {}, null, 1000000);

        assert.deepEqual(snapshot.activeIds, [], "Neither app should be matched when executable is ambiguous");
        assert.equal(Object.keys(history).length, 0);
    });
});

describe("Activity Tracker — Session Tracking & Continuous Observation", () => {
    test("tracks continuous session and increments observed duration across polls", () => {
        const apps = [
            { id: "game:fortnite", executablePaths: ["C:\\Games\\Fortnite\\FortniteClient-Win64-Shipping.exe"] }
        ];
        const running = ["C:\\Games\\Fortnite\\FortniteClient-Win64-Shipping.exe"];

        const t0 = 1000000;
        // Poll 1: Initial discovery
        const step1 = updateActivity(apps, running, {}, null, t0);
        assert.equal(step1.history["game:fortnite"].observedSessions, 1);
        assert.equal(step1.history["game:fortnite"].observedMs, 0);

        // Poll 2: 60 seconds later (within continuous threshold <= 90s)
        const t1 = t0 + 60000;
        const step2 = updateActivity(apps, running, step1.history, step1.snapshot, t1);
        assert.equal(step2.history["game:fortnite"].observedSessions, 1, "Session count remains 1 during continuous run");
        assert.equal(step2.history["game:fortnite"].observedMs, 60000, "Observed ms increased by 60s");

        // Poll 3: Another 60 seconds later
        const t2 = t1 + 60000;
        const step3 = updateActivity(apps, running, step2.history, step2.snapshot, t2);
        assert.equal(step3.history["game:fortnite"].observedSessions, 1);
        assert.equal(step3.history["game:fortnite"].observedMs, 120000);
    });

    test("gap exceeding threshold breaks continuous run and begins a new session", () => {
        const apps = [
            { id: "game:fortnite", executablePaths: ["C:\\Games\\Fortnite\\FortniteClient-Win64-Shipping.exe"] }
        ];
        const running = ["C:\\Games\\Fortnite\\FortniteClient-Win64-Shipping.exe"];

        const t0 = 1000000;
        const step1 = updateActivity(apps, running, {}, null, t0);

        // Gap of 180 seconds (> 90s continuous threshold, e.g. computer slept or tracking paused)
        const t1 = t0 + 180000;
        const step2 = updateActivity(apps, running, step1.history, step1.snapshot, t1);

        assert.equal(step2.history["game:fortnite"].observedSessions, 2, "Starts session 2 after broken gap");
        assert.equal(step2.history["game:fortnite"].observedMs, 0, "Does not bridge large inactive gap");
    });

    test("stopping/pausing tracking resets previous snapshot so resuming does not bridge gap", () => {
        const apps = [
            { id: "app:editor", executablePaths: ["C:\\Editor\\editor.exe"] }
        ];
        const running = ["C:\\Editor\\editor.exe"];

        const t0 = 1000000;
        const step1 = updateActivity(apps, running, {}, null, t0);

        // Tracking stopped/paused -> previous snapshot is set to null
        const previousSnapshot = null;
        const t1 = t0 + 60000;
        const step2 = updateActivity(apps, running, step1.history, previousSnapshot, t1);

        assert.equal(step2.history["app:editor"].observedSessions, 2, "Reset snapshot treats next observation as new session");
        assert.equal(step2.history["app:editor"].observedMs, 0, "No false time bridge added");
    });
});

describe("Activity Tracker — Duration & Date Formatting", () => {
    test("formatObservedDuration formats ms into human-readable duration", () => {
        assert.equal(formatObservedDuration(0), "< 1m");
        assert.equal(formatObservedDuration(30000), "< 1m");
        assert.equal(formatObservedDuration(60000), "1m");
        assert.equal(formatObservedDuration(5 * 60000), "5m");
        assert.equal(formatObservedDuration(65 * 60000), "1h 5m");
    });

    test("formatLastObserved formats ISO date string to DD/MM/YYYY HH:mm", () => {
        const d = new Date(2025, 0, 15, 14, 30);
        const iso = d.toISOString();
        const formatted = formatLastObserved(iso);
        assert.match(formatted, /15\/01\/2025/);
        assert.match(formatted, /\d\d:\d\d/);

        assert.equal(formatLastObserved("invalid"), "Unknown");
        assert.equal(formatLastObserved(undefined), "Unknown");
    });
});

describe("Activity Tracker — Persistence", () => {
    test("loadUsageHistory returns defaults when directory does not exist or file is missing", async () => {
        const emptyDir = path.join(os.tmpdir(), "storage-cleaner-nonexistent-" + Date.now());
        const data = await loadUsageHistory(emptyDir);

        assert.deepEqual(data.history, {});
        assert.deepEqual(data.protectedAppIds, []);
        assert.equal(data.trackingEnabled, false);
    });

    test("saveUsageHistory writes valid JSON and loadUsageHistory reads it back", async () => {
        const tempDir = path.join(os.tmpdir(), "storage-cleaner-test-" + Date.now());

        const payload = {
            history: {
                "steam:570": {
                    firstSeen: "2025-01-01T00:00:00.000Z",
                    lastSeen: "2025-01-02T10:00:00.000Z",
                    observedSessions: 5,
                    observedMs: 300000
                }
            },
            protectedAppIds: ["steam:570"],
            trackingEnabled: true
        };

        await saveUsageHistory(tempDir, payload);
        const loaded = await loadUsageHistory(tempDir);

        assert.equal(loaded.trackingEnabled, true);
        assert.deepEqual(loaded.protectedAppIds, ["steam:570"]);
        assert.equal(loaded.history["steam:570"].observedSessions, 5);
        assert.equal(loaded.history["steam:570"].observedMs, 300000);

        // Clean up
        try {
            await fs.rm(tempDir, { recursive: true, force: true });
        } catch {
            // ignore
        }
    });

    test("loadUsageHistory recovers gracefully from corrupted JSON", async () => {
        const tempDir = path.join(os.tmpdir(), "storage-cleaner-corrupt-" + Date.now());
        await fs.mkdir(tempDir, { recursive: true });
        await fs.writeFile(path.join(tempDir, "usageHistory.json"), "{ invalid json... ]", "utf8");

        const data = await loadUsageHistory(tempDir);
        assert.deepEqual(data.history, {});
        assert.deepEqual(data.protectedAppIds, []);
        assert.equal(data.trackingEnabled, false);

        // Clean up
        try {
            await fs.rm(tempDir, { recursive: true, force: true });
        } catch {
            // ignore
        }
    });
});

describe("Phase 5 — conservative leftover discovery", () => {
    const {
        classifyLeftoverItem, measureSafePath, pathsOverlap,
        preventOverlappingPaths, scanSteamLeftovers, scanLeftovers
    } = require("../scanners/leftoverScanner");

    test("missing registry entry, age and absent Steam manifest do not prove uninstallation", () => {
        for (const item of [
            {isOrphanedSteamShader:true, steamAppId:"123"},
            {isOrphanedDisposableCache:true,ageDays:120},
            {isStaleDownload:true},
            {isEntireAppDataFolder:true}
        ]) assert.equal(classifyLeftoverItem(item).category,"Needs Review");
    });
    test("installed, running, recent and manually protected owners stay protected", () => {
        for (const flag of ["isInstalled","isRunning","recentlyUsed","isProtectedApp","isSystem",
            "isSharedGPUCache","hasPersonalData","hasMods","hasSaveGames","hasConfigs","isActiveDownload"]) {
            assert.equal(classifyLeftoverItem({[flag]:true,isOldCrashDump:true}).category,"Protected");
        }
    });
    test("partial measurements are never cleanup candidates", () => {
        assert.equal(classifyLeftoverItem({complete:false,isOldCrashDump:true}).category,"Needs Review");
    });
    test("old crash dump with certain owner can be a reviewable candidate", () => {
        assert.equal(classifyLeftoverItem({complete:true,isOldCrashDump:true,ownerUncertain:false}).category,"Cleanup Candidate");
    });
    test("overlap detection is case-insensitive and separator-aware", () => {
        assert.ok(pathsOverlap("C:\\Steam\\steamapps","c:/steam/steamapps/shadercache/123"));
        assert.ok(!pathsOverlap("C:\\Steam","C:\\SteamLibrary"));
        const results=preventOverlappingPaths([{path:"C:\\Steam\\cache",size:42}],new Set(["C:\\Steam"]));
        assert.equal(results[0].size,42);
        assert.equal(results[0].countedSize,0);
    });
    test("measurement marks depth-limited scans partial and detects personal data", async () => {
        const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-test-")));
        try {
            await fs.mkdir(path.join(dir,"Saved"),{recursive:true});
            await fs.writeFile(path.join(dir,"Saved","game.sav"),"save");
            const complete=await measureSafePath(dir);
            assert.equal(complete.complete,true);
            assert.equal(complete.hasPersonalData,true);
            assert.equal(complete.size,4);
            const partial=await measureSafePath(dir,0);
            assert.equal(partial.complete,false);
        } finally { await fs.rm(dir,{recursive:true,force:true}); }
    });
    test("linked directories are never walked", {skip:process.platform==="win32"}, async () => {
        const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-test-")));
        try {
            await fs.mkdir(path.join(dir,"real"));
            await fs.writeFile(path.join(dir,"real","data"),"12345");
            await fs.symlink(path.join(dir,"real"),path.join(dir,"linked"),"dir");
            const measured=await measureSafePath(path.join(dir,"linked"));
            assert.equal(measured.size,0);
            assert.equal(measured.complete,false);
        } finally { await fs.rm(dir,{recursive:true,force:true}); }
    });
    test("Steam fixtures distinguish installed, absent, active staging and protected IDs across libraries", async () => {
        const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-steam-")));
        try {
            const a=path.join(dir,"one"), b=path.join(dir,"two");
            for (const id of ["100","200","300"]) {
                const target=path.join(a,"shadercache",id);
                await fs.mkdir(target,{recursive:true});
                await fs.writeFile(path.join(target,"cache.bin"),"shader");
            }
            await fs.mkdir(b);
            await fs.writeFile(path.join(b,"appmanifest_100.acf"),"manifest");
            await fs.mkdir(path.join(a,"downloading","400"),{recursive:true});
            await fs.writeFile(path.join(a,"downloading","400","part"),"download");
            const items=await scanSteamLeftovers([a,b],new Set(),{usageData:{protectedAppIds:["steam:300"]}});
            assert.equal(items.length,4);
            for(const id of ["100","300","400"]) assert.equal(items.find(x=>x.path.endsWith(id)).category,"Protected");
            assert.equal(items.find(x=>x.path.endsWith("200")).category,"Needs Review");
        } finally { await fs.rm(dir,{recursive:true,force:true}); }
    });
    test("full leftover scanner handles app caches and reports overlapping totals", async () => {
        const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-leftover-")));
        try {
            const local=path.join(dir,"Local"), temp=path.join(dir,"Temp");
            await fs.mkdir(path.join(local,"OldGame","Cache"),{recursive:true});
            await fs.writeFile(path.join(local,"OldGame","Cache","data.bin"),"old");
            await fs.mkdir(path.join(local,"CurrentGame","Cache"),{recursive:true});
            await fs.writeFile(path.join(local,"CurrentGame","Cache","data.bin"),"new");
            await fs.mkdir(temp);
            const items=await scanLeftovers({localAppData:local,roots:[local],steamLibraries:[],
                tempDir:temp,knownApps:[{id:"current",name:"CurrentGame",location:path.join(local,"CurrentGame"),size:10}],
                usageData:{protectedAppIds:["current"]}});
            assert.equal(items.length,2);
            assert.equal(items.find(x=>x.possibleOwner==="OldGame").category,"Needs Review");
            const current=items.find(x=>x.possibleOwner==="CurrentGame");
            assert.equal(current.category,"Protected");
            assert.equal(current.countedSize,0);
        } finally { await fs.rm(dir,{recursive:true,force:true}); }
    });
    test("root activity tracker shim loads without syntax error", () => {
        assert.equal(typeof require("../activityTracker").updateActivity,"function");
    });
    test("folder measurement rejects incomplete paths", async () => {
        const {getFolderSize}=require("../scanner");
        const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-size-")));
        try { await assert.rejects(getFolderSize(path.join(dir,"missing")),/incomplete/); }
        finally {await fs.rm(dir,{recursive:true,force:true});}
    });
    test("language parsing does not truncate Firefox", () => {
        assert.equal(extractLanguageVariant("Mozilla Firefox (x64 en-US)").baseName,"Mozilla Firefox (x64 en-US)");
    });
});

describe("Phase 6 — smart cleanup summary", () => {
    const {buildCleanupSummary}=require("../scanners/recommendationEngine");
    const {scanLeftovers,scanCrashDumps}=require("../scanners/leftoverScanner");
    test("only fully measured non-overlapping recommendations enter Can clean", () => {
        const leftovers=[
            {name:"Old dump",category:"Cleanup Candidate",sizeKind:"verified",size:100,reason:"Old crash report"},
            {name:"Partial dump",category:"Cleanup Candidate",sizeKind:"partial",size:50},
            {name:"Overlap",category:"Cleanup Candidate",sizeKind:"verified",size:80,countedSize:0},
            {name:"Unknown cache",category:"Needs Review",sizeKind:"verified",size:300},
            {name:"Active game cache",category:"Protected",sizeKind:"verified",size:500}
        ];
        const out=buildCleanupSummary({leftovers,caches:[{name:"NVIDIA DirectX Cache",protected:true,size:5000}],
            games:[{id:"epic:Fortnite",name:"Fortnite",size:10000}],apps:[{name:"Some App"}]});
        assert.deepEqual(out.canClean.map(x=>x.name),["Old dump"]);
        assert.equal(out.estimatedBytes,100);
        assert.equal(out.keep.length,7);
        assert.match(out.keep.find(x=>x.name==="Unknown cache").explanation,/Not enough information/);
    });
    test("running and manually kept apps never become uninstall recommendations",()=>{
        const out=buildCleanupSummary({apps:[{id:"a",name:"Opera GX"},{id:"b",name:"Discord"}]},
            {protectedAppIds:["b"]},["a"]);
        assert.equal(out.canClean.length,0);
        assert.match(out.keep.find(x=>x.id==="a").explanation,/running/);
        assert.match(out.keep.find(x=>x.id==="b").explanation,/chose/);
    });
    test("old standalone crash reports may be recommended, active ones and recent ones remain kept",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-dumps-")));
        try{
            const old=new Date(Date.now()-40*86400000);
            for(const name of ["OldGame.exe.123.dmp","RunningGame.exe.456.dmp","Recent.exe.789.dmp"]){
                const f=path.join(root,name);
                await fs.writeFile(f,"dump");
                if(!name.startsWith("Recent")) await fs.utimes(f,old,old);
            }
            const out=await scanCrashDumps(root,{knownApps:[{id:"running",name:"RunningGame"}],activeIds:["running"]});
            assert.equal(out.find(x=>x.name.includes("OldGame")).category,"Cleanup Candidate");
            assert.equal(out.find(x=>x.name.includes("RunningGame")).category,"Protected");
            assert.equal(out.find(x=>x.name.includes("Recent")).category,"Needs Review");
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("versioned Opera GX, Riot UI and Storage Cleaner own caches are kept",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-owner-")));
        try{
            const local=path.join(root,"Local"),temp=path.join(root,"Temp");
            await fs.mkdir(temp);
            for(const name of ["Opera GX Stable","riot-client-ux","storage-cleaner","UnidentifiedGame"]){
                const dir=path.join(local,name,"Cache");
                await fs.mkdir(dir,{recursive:true});
                await fs.writeFile(path.join(dir,"data.bin"),"cache");
            }
            const out=await scanLeftovers({localAppData:local,roots:[local],steamLibraries:[],tempDir:temp,
                knownApps:[{id:"opera",name:"Opera GX Stable 140.0.6074.48"},{id:"riot",name:"Riot Client"}],
                activeIds:["opera"],usageData:{protectedAppIds:["riot"]}});
            for(const name of ["Opera GX Stable","riot-client-ux","storage-cleaner"])
                assert.equal(out.find(x=>x.possibleOwner===name).category,"Protected");
            assert.equal(out.find(x=>x.possibleOwner==="UnidentifiedGame").category,"Needs Review");
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
});

describe("Old personal file discovery",()=>{
    const {scanOldPersonalFiles}=require("../scanners/personalFileScanner");
    const now=Date.UTC(2026,10,26), day=86400000;
    async function dateFile(file,days,content=Buffer.alloc(1024*1024)){
        await fs.writeFile(file,content);
        const timestamp=new Date(now-days*day);
        await fs.utimes(file,timestamp,timestamp);
    }
    async function dateDir(dir,days){
        const timestamp=new Date(now-days*day);
        await fs.utimes(dir,timestamp,timestamp);
    }
    test("old study folders grouped once; recent files and mixed parent excluded",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-study-")));
        try{
            const study=path.join(root,"Old notes"), mixed=path.join(root,"Mixed");
            await fs.mkdir(study);await fs.mkdir(mixed);
            await dateFile(path.join(study,"math.pdf"),800,Buffer.alloc(1024*1024));
            await dateFile(path.join(study,"physics.pdf"),900,Buffer.alloc(1024*1024));
            await dateDir(study,800);
            await dateFile(path.join(mixed,"old.pdf"),820);
            await dateFile(path.join(mixed,"new.pdf"),5);
            await dateDir(mixed,5);
            const out=await scanOldPersonalFiles({now,personalRoots:[{label:"Downloads",path:root}]});
            assert.equal(out.length,2);
            const folder=out.find(x=>x.kind==="Folder");
            assert.equal(folder.name,"Old notes");assert.equal(folder.fileCount,2);assert.equal(folder.size,2*1024*1024);
            assert.equal(out.find(x=>x.kind==="File").name,"old.pdf");
            assert.ok(out.every(x=>x.decision==="personal-review"));
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("30-day and 60-day age filters retain mixed-age files without grouping or including recent items",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-month-")));
        try{
            const dir=path.join(root,"Course");await fs.mkdir(dir);
            await dateFile(path.join(dir,"month.pdf"),30);
            await dateFile(path.join(dir,"two-months.pdf"),60);
            await dateFile(path.join(root,"recent.pdf"),29);
            await dateDir(dir,30);
            const out=await scanOldPersonalFiles({now,personalRoots:[{label:"Downloads",path:root}]});
            assert.deepEqual(out.map(i=>i.name).sort(),["month.pdf","two-months.pdf"]);
            assert.equal(out.filter(i=>i.ageDays>=60).length,1);
            assert.ok(out.every(i=>i.kind==="File"&&i.ageDays>=30));
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("older files remain findable when a folder contains different age ranges",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-age-")));
        try{
            const dir=path.join(root,"School");await fs.mkdir(dir);
            await dateFile(path.join(dir,"old.pdf"),800);
            await dateFile(path.join(dir,"less-old.pdf"),250);
            await dateDir(dir,250);
            const out=await scanOldPersonalFiles({now,personalRoots:[{label:"Documents",path:root}]});
            assert.equal(out.length,2);
            assert.equal(out.filter(x=>x.ageDays>=730).length,1);
            assert.equal(out.find(x=>x.ageDays>=730).name,"old.pdf");
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("overlapping roots and skipped folders never produce duplicate or incomplete folder candidates",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-overlap-")));
        try{
            const dir=path.join(root,"School"),hidden=path.join(dir,".git");
            await fs.mkdir(hidden,{recursive:true});
            await dateFile(path.join(dir,"report.pdf"),800);
            await dateFile(path.join(hidden,"hidden.pdf"),800);
            await dateDir(dir,800);
            const notes=[];
            const out=await scanOldPersonalFiles({now,personalRoots:[{label:"Downloads",path:root},{label:"Documents",path:dir}],
                reportIssue:m=>notes.push(m)});
            assert.equal(out.length,1);assert.equal(out[0].name,"report.pdf");
            assert.ok(notes.length);
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("old shortcuts, obvious credential names and tiny files are not listed even if old",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-useful-")));
        try{
            for(const name of ["Game.LNK","Fortnite.url","App.appref-ms","password.txt","APIKeys.json","vault.kdbx","private-key.pem","tiny.pdf"])
                await dateFile(path.join(root,name),800,name==="tiny.pdf"?"small":Buffer.alloc(2*1024*1024));
            await dateFile(path.join(root,"Old lecture.mp4"),800,Buffer.alloc(3*1024*1024));
            await dateFile(path.join(root,"Old archive.zip"),800);
            const out=await scanOldPersonalFiles({now,personalRoots:[{label:"Desktop",path:root}]});
            assert.deepEqual(out.map(i=>i.name),["Old lecture.mp4","Old archive.zip"]);
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("excluded children prevent grouped deletion; small ordinary files can form a meaningful group",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-group-")));
        try{
            const protectedFolder=path.join(root,"Mixed"),smallGroup=path.join(root,"Archived coursework");
            await fs.mkdir(protectedFolder);await fs.mkdir(smallGroup);
            await dateFile(path.join(protectedFolder,"lecture.mp4"),800);
            await dateFile(path.join(protectedFolder,"Shortcut.lnk"),800,"shortcut");
            await dateFile(path.join(protectedFolder,"password.txt"),800,"placeholder");
            await dateDir(protectedFolder,800);
            await dateFile(path.join(smallGroup,"1.pdf"),800,Buffer.alloc(600*1024));
            await dateFile(path.join(smallGroup,"2.pdf"),800,Buffer.alloc(600*1024));
            await dateDir(smallGroup,800);
            const out=await scanOldPersonalFiles({now,personalRoots:[{label:"Documents",path:root}]});
            assert.deepEqual(out.map(i=>i.name),["Archived coursework","lecture.mp4"]);
            assert.equal(out[0].kind,"Folder");
            assert.equal(out[1].kind,"File");
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("age alone never enters Can clean total",()=>{
        const {buildCleanupSummary}=require("../scanners/recommendationEngine");
        const out=buildCleanupSummary({oldPersonalFiles:[{name:"old notes.pdf",ageDays:1000,size:1000,decision:"personal-review"}]});
        assert.equal(out.estimatedBytes,0);assert.equal(out.canClean.length,0);
    });
});

describe("Phase 8 — recycle-only selection safety",()=>{
    const {snapshot,createCleanupSession,resolveSelection,recycleSelected}=require("../scanners/safeCleanup");
    const {scanOldPersonalFiles}=require("../scanners/personalFileScanner");
    async function fixture(){
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-recycle-")));
        const folder=path.join(root,"Old study folder");
        await fs.mkdir(folder);
        const file=path.join(folder,"notes.pdf");
        await fs.writeFile(file,Buffer.alloc(1024*1024,65));
        const d=new Date(Date.now()-800*86400000);
        await fs.utimes(file,d,d);await fs.utimes(folder,d,d);
        const roots=[{label:"Downloads",path:root}];
        const oldPersonalFiles=await scanOldPersonalFiles({personalRoots:roots});
        return {root,folder,file,roots,result:{categories:{oldPersonalFiles},cleanupSummary:{canClean:[]}}};
    }
    test("cleanup authorizes month-old personal files but rejects files younger than 30 days",async()=>{
        const f=await fixture();
        try{
            const now=Date.now();
            const old=new Date(now-35*86400000);
            await fs.utimes(f.file,old,old);await fs.utimes(f.folder,old,old);
            const result={categories:{oldPersonalFiles:await scanOldPersonalFiles({now,personalRoots:f.roots})}};
            assert.equal(result.categories.oldPersonalFiles.length,1);
            const session=await createCleanupSession(result,{personalRoots:f.roots,now});
            assert.equal(session.entries.size,1);
            const entry=[...session.entries.values()][0];
            assert.equal(entry.minAgeDays,30);
            const young=new Date(now-29*86400000);
            await fs.utimes(f.file,young,young);await fs.utimes(f.folder,young,young);
            const out=await recycleSelected([entry],{trashItem:async()=>assert.fail("Must not move recently changed content")});
            assert.equal(out.failed.length,1);
            assert.match(out.failed[0].message,/recently changed/);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("snapshot allowlist accepts scanned items only; renderer paths are rejected",async()=>{
        const f=await fixture();
        try{
            const session=await createCleanupSession(f.result,{personalRoots:f.roots});
            const item=f.result.categories.oldPersonalFiles[0];
            assert.ok(item.cleanupId);
            assert.equal(resolveSelection(session,[item.cleanupId]).length,1);
            assert.equal(resolveSelection(session,[item.cleanupId])[0].kind,"personal");
            assert.equal(resolveSelection(session,[item.cleanupId])[0].itemKind,"Folder");
            assert.throws(()=>resolveSelection(session,[f.folder]),/not approved/);
            assert.throws(()=>resolveSelection(session,["forged-id"]),/not approved/);
            await assert.rejects(snapshot(f.root,{root:f.root}),/outside/);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("changed folder contents are rejected instead of invoking the trash operation",async()=>{
        const f=await fixture();
        try{
            const session=await createCleanupSession(f.result,{personalRoots:f.roots});
            const entries=resolveSelection(session,[f.result.categories.oldPersonalFiles[0].cleanupId]);
            await fs.writeFile(path.join(f.folder,"new homework.pdf"),"new");
            let called=0;
            const out=await recycleSelected(entries,{trashItem:async()=>{called++;}});
            assert.equal(called,0);assert.equal(out.failed.length,1);assert.equal(out.moved.length,0);
            assert.deepEqual(await fs.readFile(f.file),Buffer.alloc(1024*1024,65));
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("installed app paths in personal folders cannot be selected",async()=>{
        const f=await fixture();
        try{
            const session=await createCleanupSession(f.result,{personalRoots:f.roots,blockedPaths:[f.file]});
            assert.equal(session.entries.size,0);
            assert.equal(f.result.categories.oldPersonalFiles[0].cleanupId,undefined);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("unchanged item invokes only injected recycle operation; failure never deletes",async()=>{
        const f=await fixture();
        try{
            const session=await createCleanupSession(f.result,{personalRoots:f.roots});
            const entries=resolveSelection(session,[f.result.categories.oldPersonalFiles[0].cleanupId]);
            let calls=[];
            const ok=await recycleSelected(entries,{trashItem:async p=>calls.push(p)});
            assert.deepEqual(calls,[f.folder]);assert.equal(ok.moved.length,1);
            const failed=await recycleSelected(entries,{trashItem:async()=>{throw new Error("Recycle Bin unavailable");}});
            assert.equal(failed.failed.length,1);
            assert.deepEqual(await fs.readFile(f.file),Buffer.alloc(1024*1024,65));
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("personal allowlist rejects shortcut, credential, tiny and containing-folder candidates",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-exclusions-")));
        try{
            const old=new Date(Date.now()-800*86400000);
            const folder=path.join(root,"Archive");
            await fs.mkdir(folder);
            const files=[path.join(folder,"Game.lnk"),path.join(root,"password.txt"),path.join(root,"tiny.pdf"),path.join(root,"lecture.mp4")];
            for(const file of files){
                await fs.writeFile(file,file.endsWith("tiny.pdf")?"small":Buffer.alloc(1024*1024));
                await fs.utimes(file,old,old);
            }
            await fs.utimes(folder,old,old);
            const items=[];
            for(const file of [...files,folder]){
                const st=await fs.stat(file);
                items.push({path:file,name:path.basename(file),size:st.isDirectory()?1024*1024:st.size,
                    kind:st.isDirectory()?"Folder":"File",fileCount:1,sizeKind:"verified",mtimeMs:st.mtimeMs,decision:"personal-review"});
            }
            const session=await createCleanupSession({categories:{oldPersonalFiles:items}},{personalRoots:[{path:root}]});
            assert.equal(session.entries.size,1);
            assert.ok(items[3].cleanupId);
            assert.ok(items.filter((_,i)=>i!==3).every(item=>!item.cleanupId));
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("a protected child added after scanning stops pending folder removal",async()=>{
        const f=await fixture();
        try{
            const session=await createCleanupSession(f.result,{personalRoots:f.roots});
            const entries=resolveSelection(session,[f.result.categories.oldPersonalFiles[0].cleanupId]);
            const old=new Date(Date.now()-800*86400000);
            const shortcut=path.join(f.folder,"App.url");
            await fs.writeFile(shortcut,"placeholder");await fs.utimes(shortcut,old,old);await fs.utimes(f.folder,old,old);
            let called=0;
            const out=await recycleSelected(entries,{trashItem:async()=>{called++;}});
            assert.equal(called,0);
            assert.equal(out.failed.length,1);
            assert.match(out.failed[0].message,/excluded items/);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("only verified old diagnostic dumps enter the diagnostic allowlist",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-dump-recycle-")));
        try{
            const file=path.join(root,"OldApp.exe.123.dmp");
            await fs.writeFile(file,"fake dump");
            const d=new Date(Date.now()-20*86400000); await fs.utimes(file,d,d);
            const st=await fs.stat(file);
            const item={name:"Old dump",path:file,size:st.size,sizeKind:"verified",mtimeMs:st.mtimeMs,category:"Cleanup Candidate"};
            const session=await createCleanupSession({cleanupSummary:{canClean:[item]}},{crashRoot:root});
            const [entry]=resolveSelection(session,[item.cleanupId]);
            assert.equal(entry.kind,"diagnostic");
            let called=0;
            const denied=await recycleSelected([entry],{canMove:async()=>false,trashItem:async()=>{called++;}});
            assert.equal(denied.failed.length,1);assert.equal(called,0);
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("expired scan cannot be used",()=>{
        assert.throws(()=>resolveSelection({entries:new Map(),expires:Date.now()-1},["id"]),/Scan again/);
    });
});

describe("Phase 8 — incremental cleanup",()=>{
    const {retireCleanupAttempts,resolveSelection,recycleSelected,createCleanupSession}=require("../scanners/safeCleanup");
    const {applyCleanupOutcome}=require("../cleanupResults");
    test("unselected IDs survive a cleanup; attempted IDs are retired without extending expiry",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-incremental-")));
        try{
            const d=new Date(Date.now()-800*86400000);
            const items=[];
            for(const name of ["one.txt","two.txt","three.txt"]){
                const file=path.join(root,name);
                await fs.writeFile(file,Buffer.alloc(1024*1024));await fs.utimes(file,d,d);
                const st=await fs.stat(file);
                items.push({name,path:file,size:st.size,mtimeMs:st.mtimeMs,kind:"File",fileCount:1,sizeKind:"verified",decision:"personal-review"});
            }
            const session=await createCleanupSession({categories:{oldPersonalFiles:items}},{personalRoots:[{path:root}]});
            const [a,b,c]=items.map(i=>i.cleanupId);
            assert.ok(a&&b&&c);
            const expires=session.expires;
            let calls=[];
            const first=await recycleSelected(resolveSelection(session,[a,b]),{trashItem:async p=>{
                if(p===items[1].path)throw new Error("Locked");
                calls.push(p);
            }});
            assert.equal(first.moved.length,1);assert.equal(first.failed.length,1);
            assert.deepEqual(retireCleanupAttempts(session,first),[]);
            assert.throws(()=>resolveSelection(session,[a]),/not approved/);
            assert.throws(()=>resolveSelection(session,[b]),/not approved/);
            assert.equal(session.expires,expires);
            const second=await recycleSelected(resolveSelection(session,[c]),{trashItem:async p=>calls.push(p)});
            retireCleanupAttempts(session,second);
            assert.deepEqual(calls,[items[0].path,items[2].path]);
            assert.equal(session.entries.size,0);
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("moving a nested item invalidates overlapping IDs, but not a sibling",()=>{
        const base=path.join(os.tmpdir(),"cleaner-test");
        const session={expires:Date.now()+10000,entries:new Map([
            ["child",{id:"child",path:path.join(base,"folder","file.txt")}],
            ["parent",{id:"parent",path:path.join(base,"folder"),name:"Folder"}],
            ["sibling",{id:"sibling",path:path.join(base,"other.txt")}]
        ])};
        const invalidated=retireCleanupAttempts(session,{moved:[{id:"child"}],failed:[]});
        assert.deepEqual(invalidated.map(i=>i.id),["parent"]);
        assert.equal(resolveSelection(session,["sibling"]).length,1);
    });
    test("snapshot updates both recommendations and inventory, retaining failed candidates",()=>{
        const a={cleanupId:"a",path:"C:\\CrashDumps\\a.dmp",size:100};
        const b={cleanupId:"b",path:"C:\\CrashDumps\\b.dmp",size:200};
        const c={cleanupId:"c",path:"C:\\Downloads\\Study",size:300};
        const result={categories:{leftovers:[{path:a.path.toLowerCase(),size:100},{path:b.path,size:200}],
            oldPersonalFiles:[c],apps:[{name:"Untouched app",size:1000}]},
            cleanupSummary:{canClean:[a,b],keep:[],estimatedBytes:300}};
        applyCleanupOutcome(result,{moved:[{id:"a"}],failed:[{id:"b",message:"File changed"}]});
        assert.equal(result.categories.leftovers.length,1);
        assert.equal(result.cleanupSummary.estimatedBytes,200);
        assert.equal(result.cleanupSummary.canClean[0].cleanupError,"File changed");
        assert.equal(result.cleanupSummary.canClean[0].cleanupId,undefined);
        assert.equal(result.categories.oldPersonalFiles[0].cleanupId,"c");
        applyCleanupOutcome(result,{moved:[{id:"c"}],failed:[]});
        assert.equal(result.categories.oldPersonalFiles.length,0);
        assert.equal(result.categories.apps.length,1);
    });
    test("renderer preserves personal tab and filters through successive cleanups, without invoking Scan PC",async()=>{
        const vm=require("node:vm");
        class Element{
            constructor(tag){this.tag=tag;this.children=[];this.style={};this.attrs={};this.className="";this.value="";this.classList={toggle:()=>{}};this._text="";}
            append(...items){for(const item of items){this.children.push(item);item.parentElement=this;if(this.tag==="select"&&this.children.length===1)this.value=item.value;}}
            appendChild(item){this.append(item);return item;}
            prepend(item){this.children.unshift(item);item.parentElement=this;}
            replaceChildren(...items){this.children=[];this._text="";this.append(...items);}
            set textContent(text){this._text=String(text);this.children=[];}
            get textContent(){return this._text+this.children.map(e=>e.textContent).join("");}
            setAttribute(key,value){this.attrs[key]=String(value);}
            descendants(){return this.children.flatMap(child=>[child,...child.descendants()]);}
            querySelector(sel){return this.descendants().find(e=>e.className.split(" ").includes(sel.slice(1)));}
            querySelectorAll(){return this.descendants().filter(e=>(e.tag==="input"||e.tag==="select")&&e.parentElement?.className==="personal-filters");}
        }
        const ids=Object.fromEntries(["scan-results","scan-errors","scanPC","storage","cleanup-report"].map(k=>[k,new Element("div")]));
        let scans=0,driveReads=0;
        ids.scanPC.click=()=>{scans++;};
        const document={getElementById:key=>ids[key],createElement:tag=>new Element(tag),createTextNode:t=>{const e=new Element("text");e.textContent=t;return e;}};
        const api={scanPC:async()=>{scans++;},getStorage:async()=>{driveReads++;return [];},recycleSelected:async picked=>({moved:picked.map(id=>({id})),failed:[]})};
        const ctx=vm.createContext({document,window:{storageAPI:api},console});
        vm.runInContext(await fs.readFile(path.join(__dirname,"../cleanupResults.js"),"utf8"),ctx);
        const source=await fs.readFile(path.join(__dirname,"../renderer.js"),"utf8");
        vm.runInContext(source.slice(0,source.indexOf("// ── Scan PC button")),ctx);
        const files=["notes A","notes B","other"].map((name,i)=>({name,cleanupId:String(i),path:"C:/Downloads/"+name,size:1024,ageDays:800,root:"Downloads"}));
        ctx.result={categories:{oldPersonalFiles:files},cleanupSummary:{canClean:[],keep:[],estimatedBytes:0},scanDuration:1000};
        vm.runInContext("renderResults(result)",ctx);
        const find=predicate=>ids["scan-results"].descendants().find(predicate);
        find(e=>e.tag==="button"&&e.textContent==="Old personal files").onclick();
        const search=find(e=>e.type==="search"),age=find(e=>e.attrs["aria-label"]==="Last modified age"),location=find(e=>e.attrs["aria-label"]==="Location");
        assert.equal(String(age.value),"30");
        assert.ok(age.children.some(o=>String(o.value)==="60"));
        search.value="notes";age.value="730";location.value="Downloads";search.oninput();
        for(const name of ["notes A","notes B"]){
            const box=find(e=>e.attrs["aria-label"]==="Select "+name);assert.ok(box);
            box.checked=true;box.onchange();
            await find(e=>e.className==="cleanup-delete").onclick();
            assert.ok(!find(e=>e.attrs["aria-label"]==="Select "+name));
            assert.equal(find(e=>e.type==="search"),search);
            assert.equal(search.value,"notes");assert.equal(age.value,"730");assert.equal(location.value,"Downloads");
            assert.equal(find(e=>e.tag==="button"&&e.textContent==="Old personal files").attrs["aria-selected"],"true");
        }
        assert.equal(scans,0);assert.equal(driveReads,2);
        assert.equal(ctx.result.categories.oldPersonalFiles.length,1);
        assert.match(ids["scan-results"].textContent,/No old files or folders found/);
    });
});

describe("Phase 9 — uninstall safely",()=>{
    const {activityLabel,protectedReason,isRunning,buildPlan,matchingRegistration,identityMatches}=require("../scanners/uninstallManager");
    const guid="{12345678-1234-ABCD-1234-123456789ABC}";
    function fixture(overrides={}){
        const location="C:\\Program Files\\ExampleApp";
        const raw={PSPath:"Microsoft.PowerShell.Core\\Registry::HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\"+guid,
            PSChildName:guid,DisplayName:"Example App",Publisher:"Example Ltd",DisplayVersion:"1.0",InstallLocation:location,
            WindowsInstaller:1,UninstallString:"MsiExec.exe /I"+guid};
        const record={registryKey:raw.PSPath,name:raw.DisplayName,publisher:raw.Publisher,version:raw.DisplayVersion,location};
        const item={id:"registry:example app|||example",source:"registry",name:"Example App",location,pathStatus:"verified",records:[record],...overrides};
        return {raw,item,record};
    }
    test("missing activity is unknown, and old observation is not a claim of non-use",()=>{
        const {item}=fixture();
        const now=Date.now();
        assert.equal(activityLabel(item,{},now).key,"unknown");
        assert.equal(activityLabel(item,{history:{[item.id]:{lastSeen:new Date(now-31*86400000).toISOString()}}},now).key,"older");
        assert.equal(activityLabel(item,{history:{[item.id]:{lastSeen:new Date(now).toISOString()}}},now).key,"recent");
    });
    test("running, manually protected, driver/security and shared launcher entries are blocked",()=>{
        const {item}=fixture();
        assert.match(protectedReason(item,{protectedAppIds:[item.id]}),/chose to keep/);
        assert.match(protectedReason(item,{},[item.id]),/running/);
        for(const name of ["Riot Vanguard","NVIDIA Graphics Driver","Microsoft Visual C++ Redistributable","Steam","Epic Games Launcher","Windows Defender","Microsoft Family Safety","Qustodio","Storage Cleaner"]){
            assert.ok(protectedReason({name}),name);
        }
        assert.ok(protectedReason({name:"Built in",packageName:"Microsoft.StartExperiencesApp"}));
        assert.ok(protectedReason({...item,records:[{...item.records[0],noRemove:true}]}));
        assert.equal(protectedReason(item),"");
    });
    test("one-time process check also identifies processes inside a Steam game's directory without executable metadata",()=>{
        const {item}=fixture({source:"steam",executablePaths:[]});
        assert.equal(isRunning(item,["c:/program files/exampleapp/bin/Game.exe"]),true);
        assert.equal(isRunning(item,["c:/program files/exampleapp2/game.exe"]),false);
        assert.equal(isRunning({...item,location:"C:\\Program Files"},["C:\\Program Files\\Other\\app.exe"]),false);
    });
    test("MSI uses only the verified product GUID and rejects altered registration or quiet switches",()=>{
        const {item,raw}=fixture();
        assert.equal(buildPlan(item,[raw]).kind,"msi");
        assert.equal(buildPlan(item,[raw]).productCode,guid);
        for(const mod of [{UninstallString:"cmd.exe /c whoami"},{UninstallString:"msiexec /x"+guid+" /qn"},{UninstallString:"msiexec /x{11111111-1111-1111-1111-111111111111}"},{WindowsInstaller:0},{NoRemove:1},{DisplayVersion:"changed"},{PSPath:"unrelated"}]){
            assert.equal(buildPlan(item,[{...raw,...mod}]).kind,"settings");
        }
        assert.equal(buildPlan({...item,pathStatus:"unknown"},[raw]).kind,"settings");
        assert.equal(buildPlan(item,[raw,raw]).kind,"settings");
        assert.equal(buildPlan({...item,records:[item.records[0],item.records[0]]},[raw]).kind,"settings");
    });
    test("classic executable must be an app-local, straightforward registered uninstaller; signature is checked in main",()=>{
        const {item,raw}=fixture();
        raw.UninstallString='"C:\\Program Files\\ExampleApp\\unins000.exe"';
        assert.equal(buildPlan(item,[raw]).kind,"exe");
        for(const cmd of ['"C:\\Program Files\\ExampleApp\\unins000.exe" /S','"C:\\Windows\\System32\\uninstall.exe"','"C:\\Program Files\\ExampleApp\\cmd.exe"','rundll32.exe dangerous.dll,Run']){
            assert.equal(buildPlan(item,[{...raw,UninstallString:cmd}]).kind,"settings");
        }
        assert.equal(buildPlan(item,[raw],[{id:"other",location:item.location+"\\other"}]).kind,"settings");
    });
    test("Steam uses a matching registration and numeric app ID; game stores otherwise use the official handoff",()=>{
        const {item,raw}=fixture({source:"steam",steamAppId:"12345"});
        raw.PSChildName="Steam App 12345";raw.UninstallString='"C:\\Program Files (x86)\\Steam\\steam.exe" steam://uninstall/12345';
        assert.deepEqual(buildPlan(item,[raw]),{kind:"steam",appId:"12345",instructions:"Follow Steam's uninstall confirmation."});
        assert.equal(buildPlan({...item,steamAppId:"12345/evil"},[raw]).kind,"settings");
        assert.equal(buildPlan(item,[{...raw,UninstallString:raw.UninstallString+" --silent"}]).kind,"settings");
        for(const source of ["epic","riot","msstore"])assert.equal(buildPlan({...item,source},[raw]).kind,"settings");
    });
    test("fresh identity must match ID, source, name and location",()=>{
        const {item,raw}=fixture();
        assert.equal(identityMatches(item,{...item,location:"c:/program files/exampleapp"}),true);
        assert.equal(identityMatches(item,{...item,location:"D:/Other"}),false);
        assert.equal(identityMatches(item,{...item,name:"Other"}),false);
        assert.equal(matchingRegistration({...item,records:[{...item.records[0],duplicateRegistration:true}]},[raw]),null);
    });
});

test("Phase 9 renderer: cancel, request, verify still present, then refresh only confirmed app",async()=>{
    const vm=require("node:vm");
    class Element{
        constructor(tag){this.tag=tag;this.children=[];this.style={};this.attrs={};this.className="";this.value="";this.classList={toggle:()=>{}};this._text="";}
        append(...items){for(const item of items){this.children.push(item);item.parentElement=this;if(this.tag==="select"&&this.children.length===1)this.value=item.value;}}
        appendChild(item){this.append(item);return item;}
        prepend(item){this.children.unshift(item);item.parentElement=this;}
        replaceChildren(...items){this.children=[];this._text="";this.append(...items);}
        set textContent(text){this._text=String(text);this.children=[];}
        get textContent(){return this._text+this.children.map(e=>e.textContent).join("");}
        setAttribute(key,value){this.attrs[key]=String(value);}
        descendants(){return this.children.flatMap(child=>[child,...child.descendants()]);}
        querySelector(sel){return this.descendants().find(e=>e.className.split(" ").includes(sel.slice(1)));}
        querySelectorAll(sel){return this.descendants().filter(e=>e.tag===sel);}
    }
    const ids=Object.fromEntries(["scan-results","scan-errors","scanPC","storage","cleanup-report"].map(k=>[k,new Element("div")]));
    let scans=0,requests=0,checks=0,driveReads=0;
    const document={getElementById:key=>ids[key],createElement:tag=>new Element(tag),createTextNode:t=>{const e=new Element("text");e.textContent=t;return e;}};
    const api={scanPC:async()=>{scans++;},getStorage:async()=>{driveReads++;return [];},
        requestUninstall:async()=>++requests===1?{cancelled:true}:{launched:true,instructions:"Follow official uninstaller"},
        checkUninstall:async()=>++checks===1?{status:"present",message:"Still installed"}:{status:"removed",message:"No longer detected"},
        dismissUninstall:async()=>({dismissed:true})};
    const ctx=vm.createContext({document,window:{storageAPI:api},console});
    vm.runInContext(await fs.readFile(path.join(__dirname,"../cleanupResults.js"),"utf8"),ctx);
    const source=await fs.readFile(path.join(__dirname,"../renderer.js"),"utf8");
    vm.runInContext(source.slice(0,source.indexOf("// ── Scan PC button")),ctx);
    const items=[{name:"Example game",id:"game",location:"C:/Games/Example",size:1024},{name:"Example dependency",id:"component",uninstallBlocked:"Shared component",size:512},{name:"Other app",id:"other",size:256}];
    ctx.result={categories:{apps:[items[1],items[2]],games:[items[0]]},cleanupSummary:{canClean:[],keep:items.slice(),estimatedBytes:0},scanDuration:1000};
    vm.runInContext("renderResults(result)",ctx);
    const find=p=>ids["scan-results"].descendants().find(p);
    const button=text=>find(e=>e.tag==="button"&&e.textContent===text);
    button("Uninstall apps & games").onclick();
    assert.equal(button("Keep").disabled,undefined); // tab exists, card below is disabled
    assert.ok(ids["scan-results"].descendants().some(e=>e.tag==="button"&&e.textContent==="Keep"&&e.disabled));
    const search=find(e=>e.attrs["aria-label"]==="Search uninstall apps");
    search.value="game";search.oninput();
    await button("Uninstall…").onclick();
    assert.equal(ctx.result.categories.games.length,1);
    assert.ok(!button("Check installed status"));
    await button("Uninstall…").onclick();
    assert.equal(ctx.result.categories.games.length,1);
    assert.equal(button("Uninstall…").disabled,false);
    assert.ok(!button("Uninstaller opened"));
    search.value="";search.oninput();
    assert.equal(ids["scan-results"].descendants().filter(e=>e.tag==="button"&&e.textContent==="Uninstall…"&&!e.disabled).length,2);
    search.value="game";search.oninput();
    await button("Dismiss").onclick();
    assert.ok(!button("Check installed status"));
    assert.equal(button("Uninstall…").disabled,false);
    await button("Uninstall…").onclick();
    await button("Check installed status").onclick();
    assert.equal(ctx.result.categories.games.length,1);
    assert.ok(button("Check installed status"));
    await button("Check installed status").onclick();
    assert.equal(ctx.result.categories.games.length,0);
    assert.equal(ctx.result.cleanupSummary.keep.length,2);
    assert.equal(search.value,"game");
    assert.equal(button("Uninstall apps & games").attrs["aria-selected"],"true");
    assert.equal(scans,0);assert.equal(driveReads,1);
});

test("Phase 9 main IPC: confirmed scan ID only, fresh running-app check, pending-then-verified status",async()=>{
    const vm=require("node:vm"),{pathToFileURL}=require("node:url");
    const handlers=new Map(),opens=[],calls=[],history=[];
    const item={id:"registry:example",source:"registry",name:"Example",location:"C:\\Apps\\Example",pathStatus:"verified",records:[]};
    let confirm=0,live=[item],running=[],directoryPresent=true,processChecks=0;
    const event={senderFrame:{url:pathToFileURL(path.join(__dirname,"../index.html")).href,routingId:1,processId:2}};
    event.sender={mainFrame:event.senderFrame};
    const mocks={
        electron:{app:{whenReady:()=>({then:()=>{}}),on:()=>{}},BrowserWindow:class{},ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},
            shell:{openExternal:async url=>opens.push(url)},dialog:{showMessageBox:async()=>{calls.push("confirm");return {response:confirm};}}},
        systeminformation:{},
        "./appScanner":{scanInstalledApps:async()=>live,readUninstallRegistrations:async()=>[]},
        "./scanners/activityTracker":{getRunningPaths:async()=>{processChecks++;return running;}},
        "node:fs":{promises:{stat:async()=>({isDirectory:()=>true}),lstat:async()=>{
            if(!directoryPresent)throw Object.assign(new Error("Not found"),{code:"ENOENT"});return {isDirectory:()=>true};
        }}}
    };
    const requireFrom=require("node:module").createRequire(path.join(__dirname,"../main.js"));
    const ctx=vm.createContext({require:name=>Object.hasOwn(mocks,name)?mocks[name]:requireFrom(name),
        process:{platform:"win32",env:{}},console,__dirname:path.join(__dirname,".."),setTimeout,clearTimeout,event,item,testJournal:{record:async e=>history.push(e),snapshot:()=>({})}});
    vm.runInContext(await fs.readFile(path.join(__dirname,"../main.js"),"utf8"),ctx);
    vm.runInContext("mainWindow={isDestroyed:()=>false,webContents:event.sender}; uninstallTargets.set(item.id,item); uninstallExpiry=Date.now()+60000;journal=testJournal;",ctx);
    const request=handlers.get("request-uninstall"),check=handlers.get("check-uninstall");
    await assert.rejects(request(event,"cmd.exe"),/not available/);
    await assert.rejects(request({...event,senderFrame:{...event.senderFrame,url:"https://example.com"}},item.id),/Unauthorized/);
    assert.equal((await request(event,item.id)).cancelled,true);
    assert.equal(processChecks,0);assert.equal(opens.length,0);
    confirm=1;running=["C:\\Apps\\Example\\example.exe"];
    await assert.rejects(request(event,item.id),/running/);assert.equal(opens.length,0);
    running=[];
    assert.equal((await request(event,item.id)).launched,true);
    assert.deepEqual(opens,["ms-settings:appsfeatures"]);
    // A different eligible app can be reviewed without dismissing the earlier request.
    const other={...item,id:"registry:other",name:"Other",location:"C:\\Apps\\Other"};
    ctx.other=other;
    vm.runInContext("uninstallTargets.set(other.id,other)",ctx);
    live=[item,other];
    assert.equal((await request(event,other.id)).launched,true);
    assert.deepEqual(opens,["ms-settings:appsfeatures","ms-settings:appsfeatures"]);
    assert.equal((await check(event,other.id)).status,"present");
    assert.equal((await handlers.get("dismiss-uninstall")(event,other.id)).dismissed,true);
    // The external UI may have been cancelled; pending status does not prevent another request.
    confirm=0;
    assert.equal((await request(event,item.id)).cancelled,true);
    assert.equal(opens.length,2);
    assert.equal((await check(event,item.id)).status,"present");
    live=[];
    assert.equal((await check(event,item.id)).status,"unknown");
    assert.equal(history.length,0);
    directoryPresent=false;
    assert.equal((await check(event,item.id)).status,"removed");
    assert.equal(history.length,1);assert.equal(history[0].kind,"uninstall");assert.equal(history[0].bytes,0);
    await assert.rejects(request(event,item.id),/not available/);
});

describe("Phase 10 — evidence-based leftover caches",()=>{
    const history=require("../scanners/leftoverHistory");
    const {scanLeftovers}=require("../scanners/leftoverScanner");
    const {buildCleanupSummary}=require("../scanners/recommendationEngine");
    const {createCleanupSession,resolveSelection,recycleSelected}=require("../scanners/safeCleanup");
    async function fixture(){
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-history-")));
        const local=path.join(root,"Local"),temp=path.join(root,"Temp"),owner=path.join(local,"ExampleGame");
        const cache=path.join(owner,"Saved","DerivedDataCache"),save=path.join(owner,"Saved","SaveGames");
        await fs.mkdir(cache,{recursive:true});await fs.mkdir(save,{recursive:true});await fs.mkdir(temp);
        await fs.writeFile(path.join(cache,"shader.udd"),"cache data");
        await fs.writeFile(path.join(save,"game.sav"),"important save");
        const d=new Date(Date.now()-60*86400000);
        await fs.utimes(path.join(cache,"shader.udd"),d,d);await fs.utimes(cache,d,d);
        const app={id:"registry:examplegame",name:"ExampleGame",source:"registry",location:path.join(root,"Install","ExampleGame"),pathStatus:"verified"};
        const context={localAppData:local,roots:[local],steamLibraries:[],tempDir:temp,inventoryComplete:true};
        return {root,local,cache,save,app,context};
    }
    async function observed(f){
        const scan=await scanLeftovers({...f.context,knownApps:[f.app]});
        return history.observeInstallations({},[f.app],scan);
    }
    test("finds specific Saved cache subfolder but never suggests user saves or the whole Saved folder",async()=>{
        const f=await fixture();
        try{
            const result=await scanLeftovers(f.context);
            assert.equal(result.length,1);assert.equal(result[0].path,f.cache);
            assert.equal(result[0].category,"Needs Review");assert.equal(result[0].cacheKind,"app-cache");
            assert.equal(result[0].ageDays,60);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("only a recorded, verified removal makes the exact previously observed cache a candidate",async()=>{
        const f=await fixture();
        try{
            const ledger=await observed(f);
            assert.equal(ledger[f.app.id].caches[0].path,f.cache);
            let result=await scanLeftovers({...f.context,leftoverHistory:ledger});
            assert.equal(result[0].category,"Needs Review");
            assert.equal(history.recordVerifiedRemoval(ledger,{...f.app,location:path.join(f.root,"Other")}),false);
            assert.equal(history.recordVerifiedRemoval(ledger,f.app),true);
            result=await scanLeftovers({...f.context,leftoverHistory:ledger});
            assert.equal(result[0].category,"Cleanup Candidate");assert.equal(result[0].cleanupKind,"removed-cache");
            const snapshot={categories:{leftovers:result},cleanupSummary:buildCleanupSummary({leftovers:result})};
            const session=await createCleanupSession(snapshot,{localCacheRoot:f.local});
            assert.equal(session.entries.size,1);
            const id=snapshot.cleanupSummary.canClean[0].cleanupId;
            const entries=resolveSelection(session,[id]);assert.equal(entries[0].kind,"removed-cache");
            const paths=[];
            const moved=await recycleSelected(entries,{canMove:async()=>true,trashItem:async p=>paths.push(p)});
            assert.equal(moved.moved.length,1);assert.deepEqual(paths,[f.cache]);
            assert.equal(await fs.readFile(path.join(f.save,"game.sav"),"utf8"),"important save");
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("remaining or reinstalled app, protected owner and incomplete inventory prevent recommendation",async()=>{
        const f=await fixture();
        try{
            const ledger=await observed(f);history.recordVerifiedRemoval(ledger,f.app);
            for(const override of [
                {knownApps:[f.app]},
                {knownApps:[{...f.app,id:"epic:new",source:"epic"}]},
                {usageData:{protectedAppIds:[f.app.id]}},
                {usageData:{history:{[f.app.id]:{lastSeen:new Date().toISOString()}}}},
                {inventoryComplete:false}
            ]){
                const result=await scanLeftovers({...f.context,leftoverHistory:ledger,...override});
                assert.notEqual(result[0].category,"Cleanup Candidate");
            }
            const reset=history.observeInstallations(ledger,[f.app],[]);
            assert.equal(reset[f.app.id].confirmedRemovedAt,null);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("unexpected files stop cleanup; metadata change after scan also blocks the Recycle Bin",async()=>{
        const f=await fixture();
        try{
            const ledger=await observed(f);history.recordVerifiedRemoval(ledger,f.app);
            let result=await scanLeftovers({...f.context,leftoverHistory:ledger});
            const state={categories:{leftovers:result},cleanupSummary:buildCleanupSummary({leftovers:result})};
            const session=await createCleanupSession(state,{localCacheRoot:f.local});
            const entries=resolveSelection(session,[state.cleanupSummary.canClean[0].cleanupId]);
            await fs.writeFile(path.join(f.cache,"save.sav"),"not cache");
            let calls=0;
            const blocked=await recycleSelected(entries,{trashItem:async()=>{calls++;}});
            assert.equal(calls,0);assert.equal(blocked.failed.length,1);
            result=await scanLeftovers({...f.context,leftoverHistory:ledger});
            assert.equal(result[0].category,"Protected");
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("unknown Steam shader cache remains review-only, historical name is displayed when available",async()=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-steam-evidence-")));
        try{
            const lib=path.join(root,"steamapps"),target=path.join(lib,"shadercache","12345");
            await fs.mkdir(target,{recursive:true});
            await fs.writeFile(path.join(target,"shader.bin"),"shader");
            const {scanSteamLeftovers}=require("../scanners/leftoverScanner");
            const records=history.sanitizeHistory({"steam:12345":{id:"steam:12345",name:"Old game",source:"steam",location:path.join(lib,"common","Old game"),confirmedRemovedAt:Date.now(),caches:[{path:target}]}});
            const result=await scanSteamLeftovers([lib],new Set(),{leftoverHistory:records,inventoryComplete:true});
            assert.equal(result[0].category,"Needs Review");assert.match(result[0].name,/Old game/);
            await fs.writeFile(path.join(lib,"appmanifest_12345.acf"),"registered");
            const installed=await scanSteamLeftovers([lib],new Set(),{leftoverHistory:records});
            assert.equal(installed[0].category,"Protected");
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("historical evidence persists locally and recovers from malformed data",async()=>{
        const f=await fixture();
        try{
            const ledger=await observed(f);history.recordVerifiedRemoval(ledger,f.app);
            await history.saveHistory(f.root,ledger);
            const loaded=await history.loadHistory(f.root);
            assert.equal(loaded[f.app.id].confirmedRemovedAt,ledger[f.app.id].confirmedRemovedAt);
            await fs.writeFile(path.join(f.root,"leftoverHistory.json"),"{bad json");
            assert.equal(Object.keys(await history.loadHistory(f.root)).length,0);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
});

test("Phase 10 leftover cache row: delete directly, preserve filters, and leave uncertain/protected caches untouched",async()=>{
    const vm=require("node:vm");
    class Element{
        constructor(tag){this.tag=tag;this.children=[];this.style={};this.attrs={};this.className="";this.value="";this.classList={toggle:()=>{}};this._text="";}
        append(...items){for(const item of items){this.children.push(item);item.parentElement=this;if(this.tag==="select"&&this.children.length===1)this.value=item.value;}}
        appendChild(item){this.append(item);return item;}
        prepend(item){this.children.unshift(item);item.parentElement=this;}
        replaceChildren(...items){this.children=[];this._text="";this.append(...items);}
        set textContent(text){this._text=String(text);this.children=[];}
        get textContent(){return this._text+this.children.map(e=>e.textContent).join("");}
        setAttribute(key,value){this.attrs[key]=String(value);}
        descendants(){return this.children.flatMap(child=>[child,...child.descendants()]);}
        querySelector(sel){return this.descendants().find(e=>e.className.split(" ").includes(sel.slice(1)));}
        querySelectorAll(sel){return this.descendants().filter(e=>e.tag===sel);}
    }
    const ids=Object.fromEntries(["scan-results","scan-errors","scanPC","storage","cleanup-report"].map(k=>[k,new Element("div")]));
    let scans=0,driveReads=0,calls=[];
    const document={getElementById:key=>ids[key],createElement:tag=>new Element(tag),createTextNode:t=>{const e=new Element("text");e.textContent=t;return e;}};
    const api={scanPC:async()=>{scans++;},getStorage:async()=>{driveReads++;return [];},
        recycleSelected:async selected=>{
            calls.push([...selected]);
            if(calls.length===1)return {cancelled:true};
            if(calls.length===2)return {moved:[{id:selected[0]}],failed:[]};
            return {moved:[],failed:[{id:selected[0],name:"Test locked cache",message:"File changed"}]};
        }};
    const ctx=vm.createContext({document,window:{storageAPI:api},console});
    vm.runInContext(await fs.readFile(path.join(__dirname,"../cleanupResults.js"),"utf8"),ctx);
    const source=await fs.readFile(path.join(__dirname,"../renderer.js"),"utf8");
    vm.runInContext(source.slice(0,source.indexOf("// ── Scan PC button")),ctx);
    const items=[
        {name:"Test unknown cache",path:"C:/Local/Unknown/Cache",cacheKind:"app-cache",category:"Needs Review",reason:"Unknown owner",size:100},
        {name:"Test protected cache",path:"C:/Local/Protected/Cache",cacheKind:"app-cache",category:"Protected",reason:"Installed owner",size:100},
        {name:"Test eligible cache",path:"C:/Local/Old/GPUCache",cacheKind:"app-cache",category:"Cleanup Candidate",cleanupKind:"removed-cache",size:2048},
        {name:"Test locked cache",path:"C:/Local/Old2/GPUCache",cacheKind:"app-cache",category:"Cleanup Candidate",cleanupKind:"removed-cache",size:1024}
    ];
    ctx.result={categories:{leftovers:items.map(x=>({...x}))},cleanupSummary:{
        canClean:[{...items[2],cleanupId:"allowed"},{...items[3],cleanupId:"locked"}],keep:[items[0],items[1]],estimatedBytes:3072},scanDuration:1000};
    vm.runInContext("renderResults(result)",ctx);
    const find=p=>ids["scan-results"].descendants().find(p);
    const button=text=>find(e=>e.tag==="button"&&e.textContent===text);
    button("Leftover caches").onclick();
    const search=find(e=>e.attrs["aria-label"]==="Search leftover caches");
    const filter=find(e=>e.attrs["aria-label"]==="Filter leftover status");
    assert.equal(filter.value,"all");
    assert.equal(button("Review only").disabled,true);
    assert.ok(ids["scan-results"].descendants().some(e=>e.tag==="button"&&e.textContent==="Keep"&&e.disabled));
    search.value="Test";search.oninput();
    const deleteButton=name=>find(e=>e.attrs["aria-label"]==="Delete cache "+name+" (Recycle Bin)");
    await deleteButton("Test eligible cache").onclick();
    assert.equal(ctx.result.categories.leftovers.length,4);
    assert.equal(deleteButton("Test eligible cache").disabled,false);
    await deleteButton("Test eligible cache").onclick();
    assert.equal(ctx.result.categories.leftovers.length,3);
    assert.equal(ctx.result.cleanupSummary.estimatedBytes,1024);
    assert.ok(!deleteButton("Test eligible cache"));
    await deleteButton("Test locked cache").onclick();
    assert.equal(ctx.result.categories.leftovers.length,3);
    assert.ok(!deleteButton("Test locked cache"));
    assert.match(ids["scan-results"].textContent,/File changed/);
    assert.equal(search.value,"Test");
    assert.equal(filter.value,"all");
    assert.equal(button("Leftover caches").attrs["aria-selected"],"true");
    assert.deepEqual(calls,[["allowed"],["allowed"],["locked"]]);
    assert.equal(scans,0);assert.equal(driveReads,1);

    // Storage details uses the same per-row removal controls and never deletes protected/unknown rows.
    ctx.result.categories.leftovers.push({name:"pip cache",path:"C:/Local/pip/Cache",cacheKind:"app-cache",
        category:"Needs Review",reason:"Optional pip cache",manualCacheFormat:"pip",cleanupId:"manual",size:4096});
    api.recycleSelected=async selected=>{calls.push([...selected]);return {moved:[{id:selected[0]}],failed:[]};};
    button("Storage details").onclick();
    const picker=find(e=>e.attrs["aria-label"]==="Storage category");
    picker.value="leftovers";picker.onchange();
    assert.equal(deleteButton("pip cache").disabled,false);
    assert.ok(!deleteButton("Test unknown cache"));
    assert.ok(!deleteButton("Test protected cache"));
    await deleteButton("pip cache").onclick();
    assert.equal(picker.value,"leftovers");
    assert.equal(button("Storage details").attrs["aria-selected"],"true");
    assert.ok(!deleteButton("pip cache"));
    assert.equal(calls.at(-1)[0],"manual");
    assert.equal(scans,0);assert.equal(driveReads,2);
});

describe("Direct file removal and optional pip cache clearing",()=>{
    const manual=require("../scanners/manualCache");
    const {scanLeftovers}=require("../scanners/leftoverScanner");
    const {buildCleanupSummary}=require("../scanners/recommendationEngine");
    const {createCleanupSession,resolveSelection,recycleSelected}=require("../scanners/safeCleanup");
    async function fixture(){
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-manual-pip-")));
        const local=path.join(root,"Local"),cache=path.join(local,"pip","Cache"),temp=path.join(root,"Temp");
        const hash="abcde"+"1".repeat(51);
        const branch=path.join(cache,"http-v2",..."abcde");
        await fs.mkdir(branch,{recursive:true});await fs.mkdir(temp);
        const file=path.join(branch,hash+".body");
        await fs.writeFile(file,Buffer.alloc(2*1024*1024));
        const old=new Date(Date.now()-81*86400000);
        for(let target=file;target!==path.dirname(cache);target=path.dirname(target))await fs.utimes(target,old,old);
        const context={localAppData:local,roots:[local],steamLibraries:[],tempDir:temp,inventoryComplete:true};
        return {root,local,cache,branch,file,old,context};
    }
    async function scanned(f){
        const leftovers=await scanLeftovers(f.context);
        return {categories:{leftovers},cleanupSummary:buildCleanupSummary({leftovers})};
    }
    test("known old pip cache is explicitly removable without classifying it as unwanted software",async()=>{
        const f=await fixture();
        try{
            const result=await scanned(f),item=result.categories.leftovers[0];
            assert.equal(item.manualCacheFormat,"pip");
            assert.equal(item.category,"Needs Review");
            assert.equal(result.cleanupSummary.estimatedBytes,0);
            assert.equal(result.cleanupSummary.canClean.length,0);
            const session=await createCleanupSession(result,{localCacheRoot:f.local});
            const [entry]=resolveSelection(session,[item.cleanupId]);
            assert.equal(entry.kind,"manual-cache");
            let moved=[];
            const out=await recycleSelected([entry],{trashItem:async p=>moved.push(p)});
            assert.equal(out.moved.length,1);assert.deepEqual(moved,[f.cache]);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("unexpected files, wrong roots, recent changes and protected owner prevent optional cache removal",async()=>{
        const f=await fixture();
        try{
            const owner={id:"registry:pip",name:"pip",location:path.join(f.root,"Python")};
            let items=await scanLeftovers({...f.context,knownApps:[owner],usageData:{protectedAppIds:[owner.id]}});
            assert.ok(items.every(i=>!i.manualCacheFormat));
            assert.equal(manual.manualCacheShape(path.join(f.local,"AC","Cache"),f.local),"");
            assert.equal(manual.manualCacheShape(path.join(f.local,"pip","other","Cache"),f.local),"");
            await fs.writeFile(path.join(f.cache,"custom.txt"),"user data");await fs.utimes(path.join(f.cache,"custom.txt"),f.old,f.old);
            await fs.utimes(f.cache,f.old,f.old);
            let result=await scanned(f);
            assert.ok(!result.categories.leftovers[0].manualCacheFormat);
            // Even a fabricated scan marker cannot bypass the backend format check.
            const item=result.categories.leftovers[0];item.manualCacheFormat="pip";
            const session=await createCleanupSession(result,{localCacheRoot:f.local});
            assert.equal(session.entries.size,0);
            await fs.unlink(path.join(f.cache,"custom.txt"));
            await fs.utimes(f.cache,new Date(),new Date());
            result=await scanned(f);
            assert.ok(!result.categories.leftovers[0].manualCacheFormat);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("recheck rejects an unexpected new cache file; busy Python tools block deletion",async()=>{
        const f=await fixture();
        try{
            const result=await scanned(f),item=result.categories.leftovers[0];
            const session=await createCleanupSession(result,{localCacheRoot:f.local});
            const entries=resolveSelection(session,[item.cleanupId]);
            assert.equal(manual.pipBusy(["C:\\Python311\\python.exe"]),true);
            assert.equal(manual.pipBusy(["C:\\Python311\\Scripts\\pip3.exe"]),true);
            assert.equal(manual.pipBusy(["C:\\Apps\\uv.exe"]),true);
            assert.equal(manual.pipBusy(["C:\\Apps\\notepad.exe"]),false);
            assert.equal(manual.pipBusy([]),true);
            const blocked=await recycleSelected(entries,{canMove:async()=>!manual.pipBusy(["C:\\Python311\\python.exe"]),trashItem:async()=>assert.fail("Must not move")});
            assert.equal(blocked.failed.length,1);
            const extra=path.join(f.branch,"unexpected.txt");
            await fs.writeFile(extra,"personal data");await fs.utimes(extra,f.old,f.old);await fs.utimes(f.branch,f.old,f.old);
            const out=await recycleSelected(entries,{trashItem:async()=>assert.fail("Must not move")});
            assert.equal(out.failed.length,1);
            assert.equal(await fs.readFile(extra,"utf8"),"personal data");
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("manual cache removal updates inventory and Keep without inflating recommendation totals",()=>{
        const {applyCleanupOutcome}=require("../cleanupResults");
        const item={name:"pip cache",path:"C:/Users/Test/AppData/Local/pip/Cache",cleanupId:"manual",manualCacheFormat:"pip",size:200};
        const result={categories:{leftovers:[item]},cleanupSummary:{canClean:[],keep:[{...item,cleanupId:undefined}],estimatedBytes:0}};
        applyCleanupOutcome(result,{moved:[{id:"manual"}],failed:[]});
        assert.equal(result.categories.leftovers.length,0);
        assert.equal(result.cleanupSummary.keep.length,0);
        assert.equal(result.cleanupSummary.estimatedBytes,0);
    });
});

describe("Duplicate files and folders in Can clean",()=>{
    const {scanDuplicates}=require("../scanners/duplicateScanner");
    const {createCleanupSession,resolveSelection,recycleSelected,retireCleanupAttempts}=require("../scanners/safeCleanup");
    const {applyCleanupOutcome}=require("../cleanupResults");
    const bytes=Buffer.alloc(1024*1024,37);
    async function fixture(){
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-dups-")));
        return {root,personalRoots:[{label:"Downloads",path:root}]};
    }
    async function put(root,name,data=bytes){
        const target=path.join(root,name);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,data);return target;
    }
    async function scan(f,extra={}){
        return {categories:{duplicateGroups:await scanDuplicates({...f,...extra}),oldPersonalFiles:[]},cleanupSummary:{canClean:[],keep:[],estimatedBytes:0}};
    }
    test("identical downloads with different names and ages match; same names/sizes with different bytes do not",async()=>{
        const f=await fixture();
        try{
            const a=await put(f.root,"notes.pdf"),b=await put(f.root,"notes (1).pdf");
            await put(f.root,"sub/notes.pdf",Buffer.alloc(bytes.length,38));
            await put(f.root,"tiny.pdf",Buffer.alloc(4));await put(f.root,"tiny (1).pdf",Buffer.alloc(4));
            const result=await scan(f),groups=result.categories.duplicateGroups;
            assert.equal(groups.length,1);assert.equal(groups[0].kind,"File");
            assert.deepEqual(new Set(groups[0].copies.map(c=>c.path)),new Set([a,b]));
            assert.equal(groups[0].copies.length,2);
            assert.equal(groups[0].size,bytes.length);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("whole matching folder content and structure are grouped without counting child files twice",async()=>{
        const f=await fixture();
        try{
            for(const folder of ["Course","Course (1)"]){
                await put(f.root,folder+"/lesson.pdf");
                await put(f.root,folder+"/sub/notes.txt",Buffer.from("notes"));
                await fs.mkdir(path.join(f.root,folder,"empty"));
            }
            await put(f.root,"Different/lesson.pdf",Buffer.alloc(bytes.length,39));
            const groups=(await scan(f)).categories.duplicateGroups;
            assert.equal(groups.length,1);assert.equal(groups[0].kind,"Folder");
            assert.equal(groups[0].copies.length,2);assert.equal(groups[0].size,bytes.length+5);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("exclusions and installed paths prevent folder grouping; hard links are not counted as duplicate storage",async()=>{
        const f=await fixture();
        try{
            await put(f.root,"A/password.txt");await put(f.root,"B/password.txt");
            await put(f.root,"A/Shortcut.lnk");await put(f.root,"B/Shortcut.lnk");
            const a=await put(f.root,"A/lesson.pdf"),b=await put(f.root,"B/lesson.pdf");
            const h=await put(f.root,"hard0.zip",Buffer.alloc(bytes.length,8));await fs.link(h,path.join(f.root,"hard1.zip"));
            const groups=(await scan(f)).categories.duplicateGroups;
            assert.equal(groups.length,1);assert.equal(groups[0].kind,"File");
            assert.deepEqual(new Set(groups[0].copies.map(c=>c.path)),new Set([a,b]));
            assert.equal((await scan(f,{knownApps:[{location:path.join(f.root,"A")}]})).categories.duplicateGroups.length,0);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("bounded content reads report partial scanning rather than claim unverified duplicates",async()=>{
        const f=await fixture();
        try{
            await put(f.root,"one.zip");await put(f.root,"two.zip");
            const reports=[];
            const groups=await scanDuplicates({...f,maxHashBytes:bytes.length,reportIssue:m=>reports.push(m)});
            assert.equal(groups.length,0);assert.ok(reports.some(m=>m.includes("budget")));
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("choose one to keep, refuse selecting all, update result and retire final ID without full rescan",async()=>{
        const f=await fixture();
        try{
            await put(f.root,"one.zip");await put(f.root,"two.zip");await put(f.root,"three.zip");
            const result=await scan(f),group=result.categories.duplicateGroups[0];
            const session=await createCleanupSession(result,{personalRoots:f.personalRoots});
            const ids=group.copies.map(c=>c.cleanupId);
            assert.ok(ids.every(Boolean));assert.equal(result.cleanupSummary.duplicateBytes,bytes.length*2);
            assert.throws(()=>resolveSelection(session,ids),/Keep at least one/);
            const out=await recycleSelected(resolveSelection(session,ids.slice(1)),{trashItem:async p=>fs.unlink(p)});
            assert.equal(out.moved.length,2);assert.equal(out.failed.length,0);
            out.invalidated=retireCleanupAttempts(session,out);
            applyCleanupOutcome(result,out);
            assert.equal(result.categories.duplicateGroups.length,0);assert.equal(result.cleanupSummary.duplicateBytes,0);
            assert.equal(session.entries.size,0);assert.deepEqual(await fs.readFile(group.copies[0].path),bytes);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("if kept copy is changed or missing, no selected duplicate is deleted",async()=>{
        const f=await fixture();
        try{
            await put(f.root,"one.zip");await put(f.root,"two.zip");
            const result=await scan(f),group=result.categories.duplicateGroups[0];
            const session=await createCleanupSession(result,{personalRoots:f.personalRoots});
            const [keep,remove]=group.copies;await fs.writeFile(keep.path,Buffer.alloc(bytes.length,42));
            const out=await recycleSelected(resolveSelection(session,[remove.cleanupId]),{trashItem:async()=>assert.fail("Must not move")});
            assert.equal(out.failed.length,1);assert.match(out.failed[0].message,/No unchanged matching copy/);
            assert.deepEqual(await fs.readFile(remove.path),bytes);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("when duplicate folder contents change, deletion is refused even if original names and sizes remain",async()=>{
        const f=await fixture();
        try{
            await put(f.root,"A/lesson.pdf");await put(f.root,"B/lesson.pdf");
            const result=await scan(f),group=result.categories.duplicateGroups[0];
            const session=await createCleanupSession(result,{personalRoots:f.personalRoots});
            const [,remove]=group.copies;
            await fs.writeFile(path.join(remove.path,"lesson.pdf"),Buffer.alloc(bytes.length,29));
            const out=await recycleSelected(resolveSelection(session,[remove.cleanupId]),{trashItem:async()=>assert.fail("Must not move")});
            assert.equal(out.failed.length,1);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("old-personal selection cannot bypass duplicate group safeguards",async()=>{
        const f=await fixture();
        try{
            await put(f.root,"one.zip");await put(f.root,"two.zip");
            const result=await scan(f),group=result.categories.duplicateGroups[0];
            result.categories.oldPersonalFiles=group.copies.map(c=>({...c,decision:"personal-review"}));
            const session=await createCleanupSession(result,{personalRoots:f.personalRoots});
            assert.equal(session.entries.size,2);
            assert.ok(result.categories.oldPersonalFiles.every(c=>!c.cleanupId));
            assert.ok([...session.entries.values()].every(e=>e.kind==="duplicate"));
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
});

test("Can clean duplicate group requires a deliberate retained copy and removes other copies without rescanning",async()=>{
    const vm=require("node:vm");
    class Element{
        constructor(tag){this.tag=tag;this.children=[];this.style={};this.attrs={};this.className="";this.value="";this.classList={toggle:()=>{}};this._text="";}
        append(...items){for(const item of items){this.children.push(item);item.parentElement=this;if(this.tag==="select"&&this.children.length===1)this.value=item.value;}}
        appendChild(item){this.append(item);return item;}
        prepend(item){this.children.unshift(item);item.parentElement=this;}
        replaceChildren(...items){this.children=[];this._text="";this.append(...items);}
        set textContent(text){this._text=String(text);this.children=[];}
        get textContent(){return this._text+this.children.map(e=>e.textContent).join("");}
        setAttribute(key,value){this.attrs[key]=String(value);}
        descendants(){return this.children.flatMap(child=>[child,...child.descendants()]);}
        querySelector(sel){return this.descendants().find(e=>e.className.split(" ").includes(sel.slice(1)));}
        querySelectorAll(sel){return this.descendants().filter(e=>e.tag===sel);}
    }
    const ids=Object.fromEntries(["scan-results","scan-errors","scanPC","storage","cleanup-report"].map(k=>[k,new Element("div")]));
    let scans=0,driveReads=0,calls=[];
    const document={getElementById:key=>ids[key],createElement:tag=>new Element(tag),createTextNode:t=>{const e=new Element("text");e.textContent=t;return e;}};
    const api={scanPC:async()=>{scans++;},getStorage:async()=>{driveReads++;return [];},
        recycleSelected:async selected=>{
            calls.push([...selected]);
            if(calls.length===1)return {cancelled:true};
            if(calls.length===2)return {moved:[{id:selected[0]}],failed:[]};
            return {moved:[],failed:[{id:selected[0],name:"Test locked cache",message:"File changed"}]};
        }};
    const ctx=vm.createContext({document,window:{storageAPI:api},console});
    vm.runInContext(await fs.readFile(path.join(__dirname,"../cleanupResults.js"),"utf8"),ctx);
    const source=await fs.readFile(path.join(__dirname,"../renderer.js"),"utf8");
    vm.runInContext(source.slice(0,source.indexOf("// ── Scan PC button")),ctx);
    api.recycleSelected=async selected=>{
        calls.push([...selected]);
        return {moved:selected.map(id=>({id})),failed:[]};
    };
    const group={id:"group",kind:"File",size:1024*1024,copies:[
        {name:"Course.zip",path:"C:/Downloads/Course.zip",cleanupId:"a"},
        {name:"Course (1).zip",path:"C:/Downloads/Course (1).zip",cleanupId:"b"},
        {name:"Course (2).zip",path:"C:/Downloads/Course (2).zip",cleanupId:"c"}
    ]};
    ctx.result={categories:{duplicateGroups:[group]},cleanupSummary:{canClean:[],keep:[],estimatedBytes:0,duplicateBytes:2*group.size},scanDuration:1000};
    vm.runInContext("renderResults(result)",ctx);
    const find=p=>ids["scan-results"].descendants().find(p);
    assert.match(ids["scan-results"].textContent,/Duplicate file — Course.zip/);
    assert.match(ids["scan-results"].textContent,/3 matching copies/);
    const picker=find(e=>e.attrs["aria-label"]==="Choose copy to keep");
    const remove=find(e=>e.textContent==="Delete other copies…");
    assert.equal(remove.disabled,true);
    picker.value="b";picker.onchange();
    assert.equal(remove.disabled,false);
    await remove.onclick();
    assert.deepEqual(calls,[["a","c"]]);
    assert.equal(ctx.result.categories.duplicateGroups.length,0);
    assert.equal(ctx.result.cleanupSummary.duplicateBytes,0);
    assert.match(ids["scan-results"].textContent,/2 duplicate copies moved/);
    assert.equal(scans,0);assert.equal(driveReads,1);
});

describe("Phase 12 — deep storage analysis",()=>{
    const deep=require("../scanners/deepStorage");
    const MiB=1024**2;
    async function fixture(){
        const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"cleaner-deep-")));
        async function put(relative,size){
            const p=path.join(root,relative);await fs.mkdir(path.dirname(p),{recursive:true});
            const handle=await fs.open(p,"w");try{await handle.truncate(size);}finally{await handle.close();}return p;
        }
        return {root,put,downloads:path.join(root,"Downloads")};
    }
    test("recursive accounting, category totals, large-file filters and navigation agree",async()=>{
        const f=await fixture();
        try{
            await f.put("Downloads/movie.mp4",120*MiB);
            await f.put("Downloads/archive.zip",510*MiB);
            await f.put("Games/Title/data.pak",1100*MiB);
            await f.put("Documents/note.pdf",500);
            const session=await deep.scanStorageTree(f.root,{personalRoots:[f.downloads],appRoots:[{path:path.join(f.root,"Games"),category:"Games"}]});
            const root=deep.getStorageView(session,session.rootId);
            assert.equal(root.size,1730*MiB+500);
            assert.equal(root.categories.reduce((sum,[,size])=>sum+size,0),root.size);
            assert.equal(root.fileCount,4);assert.equal(root.folderCount,3);assert.equal(root.fileMatches,3);
            assert.ok(root.complete);
            assert.equal(root.files[0].category,"Games & game data");assert.equal(root.files[0].canDelete,false);
            assert.equal(deep.getStorageView(session,session.rootId,{minimum:500*MiB}).fileMatches,2);
            assert.equal(deep.getStorageView(session,session.rootId,{minimum:1024*MiB}).fileMatches,1);
            const downloads=root.folders.find(x=>x.name==="Downloads");
            const dv=deep.getStorageView(session,downloads.id,{category:"Archives",query:"archive"});
            assert.equal(dv.size,630*MiB);assert.equal(dv.breadcrumbs.length,2);assert.equal(dv.fileMatches,1);
            assert.equal(dv.files[0].canDelete,true);
            assert.throws(()=>deep.getStorageView(session,"C:/anything"),/not in the latest/);
            assert.throws(()=>deep.getStorageView(session,session.rootId,{minimum:0}),/Invalid/);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("installed games and standalone game data share one category, totals and filter",async()=>{
        const f=await fixture();
        try{
            await f.put("Games/Fortnite/chunk.ucas",140*MiB);
            await f.put("Games/Fortnite/launcher.exe",110*MiB);
            await f.put("Downloads/old.pak",130*MiB);
            await f.put("Downloads/small.vpk",20*MiB);
            await f.put("Apps/Editor/resource.pak",150*MiB);
            const appRoots=[{path:path.join(f.root,"Games","Fortnite"),category:"Games"},
                {path:path.join(f.root,"Apps","Editor"),category:"Applications"}];
            const session=await deep.scanStorageTree(f.root,{appRoots});
            const view=deep.getStorageView(session,session.rootId);
            assert.deepEqual(view.categories,[["Games & game data",400*MiB],["Applications",150*MiB]]);
            const filtered=deep.getStorageView(session,session.rootId,{category:"Games & game data"});
            assert.equal(filtered.fileMatches,2);
            assert.ok(filtered.files.every(f=>f.category==="Games & game data"&&!f.canDelete));
            assert.equal(deep.getStorageView(session,session.rootId,{category:"Game data"}).fileMatches,2);
            assert.equal(deep.getStorageView(session,session.rootId,{category:"Games"}).fileMatches,2);
            assert.equal(deep.getStorageView(session,session.rootId,{category:"Games & game data",minimum:500*MiB}).fileMatches,0);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("application results aggregate installation sizes including small components, not individual DLLs",async()=>{
        const f=await fixture();
        try{
            await f.put("Program Files/Chrome/Application/chrome.dll",250*MiB);
            await f.put("Program Files/Chrome/Application/resources.pak",45*MiB);
            await f.put("Program Files/Chrome/another.dat",30*MiB);
            await f.put("Program Files/Editor/part-one.dll",70*MiB);
            await f.put("Program Files/Editor/part-two.dll",65*MiB);
            const session=await deep.scanStorageTree(f.root,{appRoots:[
                {path:path.join(f.root,"Program Files","Chrome"),name:"Google Chrome",category:"Applications"},
                {path:path.join(f.root,"Program Files","Editor"),name:"Example Editor",category:"Applications"}
            ]});
            const view=deep.getStorageView(session,session.rootId,{category:"Applications"});
            assert.equal(view.fileMatches,2);
            assert.deepEqual(view.files.map(f=>[f.name,f.size,f.kind,f.canDelete]),[
                ["Google Chrome",325*MiB,"Installation",false],["Example Editor",135*MiB,"Installation",false]
            ]);
            assert.equal(view.size,460*MiB);
            assert.equal(view.largeCount,0); // no individual installation components are offered
            assert.ok(view.files.every(f=>f.folderId&&!f.partial));
            assert.equal(deep.getStorageView(session,session.rootId,{category:"Applications",query:"chrome"}).fileMatches,1);
            const chrome=deep.getStorageView(session,view.files[0].folderId);
            assert.equal(chrome.size,325*MiB);
            assert.equal(chrome.files[0].name,"Google Chrome");
            await assert.rejects(deep.verifyDeepFile(session,view.files[0].id),/not eligible/);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("bounded scans enumerate shallow branches before spending the budget on deep installations",async()=>{
        const f=await fixture();
        try{
            for(let i=0;i<20;i++)await f.put("Program Files/App/Deep/"+i+".dll",1);
            await f.put("Users/Personal/video.mp4",120*MiB);
            await f.put("Windows/system.dat",1);
            const updates=[];
            const session=await deep.scanStorageTree(f.root,{maxEntries:8,onProgress:p=>updates.push(p)});
            const view=deep.getStorageView(session,session.rootId);
            assert.equal(view.folderCount,3);
            assert.ok(view.folders.some(f=>f.name==="Users"));
            assert.ok(view.folders.some(f=>f.name==="Windows"));
            assert.equal(view.complete,false);
            assert.equal(view.limit,"Entry limit reached");
            assert.equal(view.visited,8);
            assert.equal(updates.at(-1).measuredBytes,view.size);
            assert.equal(updates.at(-1).foldersDiscovered,session.nodes.size);
            assert.ok(view.foldersDiscovered>=view.foldersScanned);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("nested installations have disjoint ownership and totals",async()=>{
        const f=await fixture();
        try{
            await f.put("Apps/Parent/parent.dll",120*MiB);
            await f.put("Apps/Parent/Child/child.pak",140*MiB);
            const session=await deep.scanStorageTree(f.root,{appRoots:[
                {path:path.join(f.root,"Apps","Parent"),name:"Parent",category:"Applications"},
                {path:path.join(f.root,"Apps","Parent","Child"),name:"Child",category:"Games"}
            ]});
            const v=deep.getStorageView(session,session.rootId);
            assert.equal(v.size,260*MiB);
            assert.deepEqual(v.files.map(f=>[f.name,f.size]),[["Child",140*MiB],["Parent",120*MiB]]);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("linked files are counted once and redirected directories do not contribute duplicated storage",async()=>{
        const f=await fixture();
        try{
            const movie=await f.put("Downloads/movie.mp4",120*MiB);
            await fs.link(movie,path.join(f.downloads,"second.mp4"));
            await fs.symlink(f.downloads,path.join(f.root,"redirected"),"dir");
            const session=await deep.scanStorageTree(f.root,{personalRoots:[f.downloads]});
            const view=deep.getStorageView(session,session.rootId);
            assert.equal(view.size,120*MiB);assert.equal(view.fileCount,1);assert.equal(view.hardLinksSkipped,1);
            assert.equal(view.files[0].canDelete,false);assert.equal(view.complete,false);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("bounded or stopped scans report partial results and never claim full measurement",async()=>{
        const f=await fixture();
        try{
            await f.put("one.mp4",120*MiB);await f.put("two.mp4",130*MiB);
            let session=await deep.scanStorageTree(f.root,{maxEntries:1});
            let view=deep.getStorageView(session,session.rootId);
            assert.equal(view.complete,false);assert.match(view.limit,/Entry limit/);
            const controller=new AbortController();controller.abort();
            session=await deep.scanStorageTree(f.root,{signal:controller.signal});view=deep.getStorageView(session,session.rootId);
            assert.equal(view.complete,false);assert.equal(view.limit,"Cancelled");
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("only eligible personal file types and paths can receive delete actions",async()=>{
        const f=await fixture();
        try{
            const good=await f.put("Downloads/lecture.mp4",120*MiB);
            const blocked=await f.put("Downloads/GameInstall/game.zip",120*MiB);
            await f.put("Downloads/Saves/backup.zip",120*MiB);
            await f.put("Downloads/password.txt",120*MiB);
            await f.put("Downloads/installer.exe",120*MiB);
            await f.put("Other/lecture.mp4",120*MiB);
            const options={personalRoots:[f.downloads],blockedPaths:[path.dirname(blocked)]};
            const session=await deep.scanStorageTree(f.root,options);
            const view=deep.getStorageView(session,session.rootId);
            const allowed=view.files.filter(x=>x.canDelete);assert.deepEqual(allowed.map(x=>x.path),[good]);
            const file=await deep.verifyDeepFile(session,allowed[0].id,options);assert.equal(file.path,good);
            for(const row of view.files.filter(x=>!x.canDelete)){
                await assert.rejects(deep.verifyDeepFile(session,row.id,options),/not eligible/);
            }
            await assert.rejects(deep.verifyDeepFile(session,allowed[0].id,{...options,blockedPaths:[good]}),/protected/);
            await assert.rejects(deep.verifyDeepFile(session,good,options),/not eligible/);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("changed files and expired or stale sessions cannot be deleted",async()=>{
        const f=await fixture();
        try{
            const file=await f.put("Downloads/video.mp4",120*MiB);
            const options={personalRoots:[f.downloads]};
            const session=await deep.scanStorageTree(f.root,options);
            const [row]=deep.getStorageView(session,session.rootId).files;
            await fs.truncate(file,121*MiB);
            await assert.rejects(deep.verifyDeepFile(session,row.id,options),/changed/);
            session.stale=true;
            await assert.rejects(deep.verifyDeepFile(session,row.id,options),/Analyze storage again/);
            assert.equal(deep.getStorageView(session,session.rootId).files[0].canDelete,false);
            session.stale=false;session.expires=Date.now()-1;
            await assert.rejects(deep.verifyDeepFile(session,row.id,options),/Analyze storage again/);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("successful file removal updates ancestors, category breakdown and filtered results incrementally",async()=>{
        const f=await fixture();
        try{
            await f.put("Downloads/video.mp4",120*MiB);await f.put("Downloads/notes.pdf",200*MiB);
            const session=await deep.scanStorageTree(f.root,{personalRoots:[f.downloads]});
            let view=deep.getStorageView(session,session.rootId);
            const video=view.files.find(x=>x.name==="video.mp4");
            deep.removeDeepFile(session,video.id);
            view=deep.getStorageView(session,session.rootId);
            assert.equal(view.size,200*MiB);assert.equal(view.fileCount,1);assert.equal(view.fileMatches,1);
            assert.deepEqual(view.categories,[["Documents",200*MiB]]);
            assert.equal(view.folders[0].size,200*MiB);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
    test("large file result cap and pagination remain accurate",async()=>{
        const f=await fixture();
        try{
            for(let i=0;i<23;i++)await f.put("Downloads/"+i+".zip",(120+i)*MiB);
            const session=await deep.scanStorageTree(f.root,{maxFiles:21});
            const view=deep.getStorageView(session,session.rootId);
            assert.equal(view.largeCount,23);assert.equal(view.largeRetained,21);assert.equal(view.files.length,20);
            assert.equal(view.pageCount,2);assert.equal(view.files[0].size,142*MiB);
            assert.equal(deep.getStorageView(session,session.rootId,{page:1}).files.length,1);
        }finally{await fs.rm(f.root,{recursive:true,force:true});}
    });
});

test("Phase 12 IPC selects native folders or mounted drives and confirms only scanned IDs",async()=>{
    const vm=require("node:vm"),{pathToFileURL}=require("node:url");
    const handlers=new Map(),calls=[],history=[];
    const event={senderFrame:{url:pathToFileURL(path.join(__dirname,"../index.html")).href,routingId:1,processId:2}};
    event.sender={mainFrame:event.senderFrame,send:()=>{}};
    let response=0,cancelFolder=false;
    const fakeFile={id:"file-id",path:"C:\\Users\\Test\\Downloads\\movie.mp4",name:"movie.mp4",size:120*1024**2};
    const mocks={
        electron:{app:{whenReady:()=>({then:()=>{}}),on:()=>{},getPath:k=>"C:\\Users\\Test\\"+k},
            BrowserWindow:class{},ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},
            shell:{trashItem:async p=>calls.push(["trash",p])},
            dialog:{showOpenDialog:async()=>({canceled:cancelFolder,filePaths:["D:\\Study"]}),
                showMessageBox:async()=>({response})}},
        systeminformation:{fsSize:async()=>[{mount:"C:",size:512,used:400}]},
        "./scanners/deepStorage":{
            scanStorageTree:async(root)=>{calls.push(["analyze",root]);return {rootId:"root-id",stale:false};},
            getStorageView:(_session,id)=>{if(id!=="root-id")throw new Error("unknown folder");return {id};},
            verifyDeepFile:async(_session,id)=>{calls.push(["verify",id]);if(id!==fakeFile.id)throw new Error("Not eligible");return fakeFile;},
            removeDeepFile:(_session,id)=>calls.push(["update",id]),
            overlap:()=>false
        }
    };
    const requireFrom=require("node:module").createRequire(path.join(__dirname,"../main.js"));
    const ctx=vm.createContext({require:name=>Object.hasOwn(mocks,name)?mocks[name]:requireFrom(name),
        process:{platform:"win32",env:{}},console,__dirname:path.join(__dirname,".."),setTimeout,clearTimeout,AbortController,event,testJournal:{record:async e=>history.push(e),snapshot:()=>({})}});
    vm.runInContext(await fs.readFile(path.join(__dirname,"../main.js"),"utf8"),ctx);
    vm.runInContext("mainWindow={isDestroyed:()=>false,webContents:event.sender};journal=testJournal",ctx);
    const scan=handlers.get("deep-storage-scan"),remove=handlers.get("deep-storage-delete");
    await assert.rejects(scan({...event,senderFrame:{...event.senderFrame,url:"https://example.com"}},{kind:"drive",mount:"C:"}),/Unauthorized/);
    await assert.rejects(scan(event,{kind:"drive",mount:"Z:"}),/not available/);
    await assert.rejects(scan(event,{kind:"drive",mount:"C:\\Windows"}),/Invalid drive/);
    assert.equal((await scan(event,{kind:"drive",mount:"c:"})).volume.used,400);
    assert.deepEqual(calls[0],["analyze","C:\\"]);
    cancelFolder=true;assert.equal((await scan(event,{kind:"folder"})).cancelled,true);
    cancelFolder=false;await scan(event,{kind:"folder",path:"C:\\Windows"});
    assert.deepEqual(calls[1],["analyze","D:\\Study"]); // only native picker result used
    await assert.rejects(remove(event,fakeFile.path),/Not eligible/);
    assert.equal((await remove(event,fakeFile.id)).cancelled,true);
    assert.ok(!calls.some(c=>c[0]==="trash"));assert.equal(history.length,0);
    response=1;
    const out=await remove(event,fakeFile.id);
    assert.equal(out.moved[0].path,fakeFile.path);
    assert.equal(history.length,1);assert.equal(history[0].kind,"deep");assert.equal(history[0].bytes,fakeFile.size);
    assert.deepEqual(calls.slice(-4),[["verify","file-id"],["verify","file-id"],["trash",fakeFile.path],["update","file-id"]]);
});

test("Phase 12 renderer drilldown, filters and direct deletion preserve analysis without Scan PC",async()=>{
    const vm=require("node:vm");
    class Element{
        constructor(tag){this.tag=tag;this.children=[];this.style={};this.attrs={};this.className="";this.value="";this._text="";this.listeners={};}
        append(...items){for(const item of items){this.children.push(item);item.parentElement=this;if(this.tag==="select"&&this.children.length===1)this.value=item.value;}}
        appendChild(item){this.append(item);return item;}
        replaceChildren(...items){this.children=[];this._text="";this.value=this.tag==="select"?"":this.value;this.append(...items);}
        set textContent(text){this._text=String(text);this.children=[];}
        get textContent(){return this._text+this.children.map(e=>e.textContent).join("");}
        get options(){return this.children;}
        setAttribute(key,value){this.attrs[key]=String(value);}
        addEventListener(key,cb){this.listeners[key]=cb;}
        descendants(){return this.children.flatMap(child=>[child,...child.descendants()]);}
        querySelectorAll(sel){return this.descendants().filter(e=>sel.split(",").includes(e.tag));}
    }
    const ids=Object.fromEntries(["deep-storage-panel","deep-storage-body","scanPC"].map(k=>[k,new Element("div")]));
    const calls=[];let moved=false,staleCallback,external=0,driveReads=0;
    const root={id:"root",name:"C:\\"},folder={id:"downloads",name:"Downloads",size:120*1024**2,complete:true};
    function makeView(id,filters={}){
        const files=moved?[]:[{id:"movie",name:"video.mp4",path:"C:/Downloads/video.mp4",size:120*1024**2,category:"Videos",mtimeMs:Date.now(),canDelete:true}];
        const matching=filters.minimum>=500*1024**2?[]:files;
        return {id,rootId:"root",path:id==="root"?"C:\\":"C:\\Downloads",breadcrumbs:id==="root"?[root]:[root,folder],
            size:moved?0:folder.size,fileCount:moved?0:1,folderCount:id==="root"?1:0,directBytes:id==="root"?0:moved?0:folder.size,directCount:id==="root"?0:moved?0:1,
            complete:true,folders:id==="root"?[folder]:[],categories:moved?[]:[["Videos",folder.size]],files:matching,fileMatches:matching.length,
            largeCount:files.length,largeRetained:files.length,visited:2,skipped:0,hardLinksSkipped:0,page:0,pageCount:1};
    }
    const api={getStorage:async()=>[{mount:"C:",used:409,size:475}],analyzeStorage:async scope=>{calls.push(["analyze",scope.kind]);return {view:makeView("root"),volume:{used:409,size:475},deletionEnabled:true};},
        onStorageAnalysisProgress:()=>()=>{},onStorageAnalysisStale:fn=>{staleCallback=fn;},
        getStorageView:async(id,filters)=>{calls.push(["view",id,filters.minimum]);return makeView(id,filters);},
        deleteLargeFile:async id=>{calls.push(["delete",id]);moved=true;return {moved:[{id}],failed:[]};}};
    const document={getElementById:key=>ids[key],createElement:tag=>new Element(tag)};
    const ctx=vm.createContext({document,window:{storageAPI:api},console,cleanupUiBusy:false,formatSize:n=>String(n),
        loadStorage:async()=>{driveReads++;},applyExternalCleanup:()=>{external++;}});
    vm.runInContext(await fs.readFile(path.join(__dirname,"../deepStorageUI.js"),"utf8"),ctx);
    ids["deep-storage-panel"].open=true;await ids["deep-storage-panel"].listeners.toggle();await Promise.resolve();
    const find=p=>ids["deep-storage-body"].descendants().find(p);
    const btn=t=>find(e=>e.tag==="button"&&e.textContent===t);
    await btn("Analyze drive").onclick();
    assert.match(ids["deep-storage-body"].textContent,/Storage by file type/);
    assert.ok(find(e=>e.attrs["aria-label"]==="File category").children.some(o=>o.value==="Games & game data"));
    assert.ok(!find(e=>e.attrs["aria-label"]==="File category").children.some(o=>o.value==="Game data"||o.value==="Games"));
    await btn("📁 Downloads").onclick();
    assert.equal(calls.at(-1)[1],"downloads");
    let min=find(e=>e.attrs["aria-label"]==="Minimum file size");min.value=String(500*1024**2);await min.onchange();
    assert.match(ids["deep-storage-body"].textContent,/No large files match/);
    min=find(e=>e.attrs["aria-label"]==="Minimum file size");min.value=String(100*1024**2);await min.onchange();
    await btn("Delete…").onclick();
    assert.deepEqual(calls.find(c=>c[0]==="delete"),["delete","movie"]);
    assert.equal(external,1);assert.equal(driveReads,1);assert.equal(calls.filter(c=>c[0]==="analyze").length,1);
    assert.match(ids["deep-storage-body"].textContent,/No large files match/);
    staleCallback();
    assert.match(ids["deep-storage-body"].textContent,/Analyze again/);
});

describe("Phase 13 — truthful cleanup history",()=>{
    const log=require("../scanners/cleanupHistory");
    const now=Date.parse("2026-11-26T00:00:00Z");
    test("empty and failed operations are not logged; counts and sizes reflect only successful moves",()=>{
        assert.equal(log.makeEvent("recycle",[],now),null);
        const event=log.makeEvent("recycle",[{id:"a",name:"private.pdf",path:"C:/private.pdf",size:100},{id:"b",size:200}],now);
        assert.deepEqual(event,{kind:"recycle",at:new Date(now).toISOString(),count:2,bytes:300});
        assert.ok(!JSON.stringify(event).includes("private"));
        const history=log.append(log.emptyHistory(),event);
        assert.deepEqual(history.totals,{movedItems:2,movedBytes:300,verifiedUninstalls:0,operations:1});
        const uninstall=log.append(history,log.makeEvent("uninstall",[{size:9000}],now));
        assert.deepEqual(uninstall.totals,{movedItems:2,movedBytes:300,verifiedUninstalls:1,operations:2});
        assert.equal(uninstall.events[0].bytes,0);
    });
    test("recent history stays bounded without losing aggregate totals",()=>{
        let state=log.emptyHistory();
        for(let i=0;i<log.MAX_EVENTS+23;i++)state=log.append(state,log.makeEvent("deep",[{size:10}],now+i));
        assert.equal(state.events.length,log.MAX_EVENTS);
        assert.equal(state.totals.operations,log.MAX_EVENTS+23);
        assert.equal(state.totals.movedBytes,10*(log.MAX_EVENTS+23));
        assert.deepEqual(log.normalizeHistory(state),state);
        assert.throws(()=>log.normalizeHistory({...state,totals:{...state.totals,movedBytes:1}}),/totals/);
    });
    test("serial writes persist across restart; clearing the log leaves other settings intact",async()=>{
        const root=await fs.mkdtemp(path.join(os.tmpdir(),"cleanup-journal-"));
        try{
            await fs.writeFile(path.join(root,"usageHistory.json"),"unchanged");
            const journal=await log.openCleanupHistory(root);
            await Promise.all([journal.record(log.makeEvent("recycle",[{size:200}],now)),
                journal.record(log.makeEvent("deep",[{size:500}],now+1)),journal.record(log.makeEvent("uninstall",[],now+2))]);
            const saved=await log.openCleanupHistory(root);
            assert.deepEqual(saved.snapshot().totals,{movedItems:2,movedBytes:700,verifiedUninstalls:1,operations:3});
            assert.equal(saved.snapshot().events.length,3);
            const cleared=await saved.clear();
            assert.deepEqual(cleared.totals,log.emptyHistory().totals);
            assert.equal((await log.openCleanupHistory(root)).snapshot().events.length,0);
            assert.equal(await fs.readFile(path.join(root,"usageHistory.json"),"utf8"),"unchanged");
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("corruption warns instead of reporting false statistics; failed saves do not mutate totals",async()=>{
        const root=await fs.mkdtemp(path.join(os.tmpdir(),"cleanup-corrupt-"));
        try{
            await fs.writeFile(path.join(root,"cleanupHistory.json"),"{bad json");
            const journal=await log.openCleanupHistory(root);
            assert.match(journal.snapshot().warning,/could not be read/);
            assert.deepEqual(journal.snapshot().totals,log.emptyHistory().totals);
            await fs.rm(path.join(root,"cleanupHistory.json"));
            await fs.mkdir(path.join(root,"cleanupHistory.json"));
            await assert.rejects(journal.record(log.makeEvent("deep",[{size:10}],now)));
            assert.match(journal.snapshot().warning,/could not be saved/);
            assert.equal(journal.snapshot().totals.movedItems,0);
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
    test("history IPC is local-only and records partial batch success, not cancellation or failures",async()=>{
        const vm=require("node:vm"),{pathToFileURL}=require("node:url");
        const handlers=new Map(),updates=[],root=await fs.mkdtemp(path.join(os.tmpdir(),"cleanup-history-ipc-"));
        const event={senderFrame:{url:pathToFileURL(path.join(__dirname,"../index.html")).href,routingId:1,processId:2}};
        event.sender={mainFrame:event.senderFrame,send:(name,data)=>{if(name==="cleanup-history-updated")updates.push(data);}};
        let response=0,output={moved:[{id:"a",size:200}],failed:[{id:"b",size:1000}]};
        const journal=await log.openCleanupHistory(root);
        const mocks={electron:{app:{whenReady:()=>({then:()=>{}}),on:()=>{},getPath:()=>root},BrowserWindow:class{},ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},shell:{},dialog:{showMessageBox:async()=>({response})}},
            systeminformation:{},
            "./scanners/safeCleanup":{resolveSelection:()=>[{kind:"personal",id:"a",size:200,name:"A"},{kind:"personal",id:"b",size:1000,name:"B"}],recycleSelected:async()=>output,retireCleanupAttempts:()=>[]}};
        const requireFrom=require("node:module").createRequire(path.join(__dirname,"../main.js"));
        const ctx=vm.createContext({require:name=>Object.hasOwn(mocks,name)?mocks[name]:requireFrom(name),process:{platform:"win32",env:{}},
            console,__dirname:path.join(__dirname,".."),setTimeout,clearTimeout,event,testJournal:journal});
        try{
            vm.runInContext(await fs.readFile(path.join(__dirname,"../main.js"),"utf8"),ctx);
            vm.runInContext("mainWindow={isDestroyed:()=>false,webContents:event.sender};journal=testJournal;cleanupSession={expires:Date.now()+60000};",ctx);
            const read=handlers.get("get-cleanup-history"),clear=handlers.get("clear-cleanup-history"),recycle=handlers.get("recycle-selected");
            assert.throws(()=>read({...event,senderFrame:{...event.senderFrame,url:"https://example.com"}}),/Unauthorized/);
            assert.equal((await recycle(event,["a","b"])).cancelled,true);
            assert.equal(read(event).totals.operations,0);
            response=1;await recycle(event,["a","b"]);
            assert.equal(read(event).totals.movedBytes,200);assert.equal(read(event).totals.movedItems,1);assert.equal(updates.length,1);
            output={moved:[],failed:[{id:"b"}]};
            await recycle(event,["b"]);assert.equal(read(event).totals.operations,1);
            response=0;assert.equal((await clear(event)).cancelled,true);assert.equal(read(event).totals.operations,1);
            response=1;await clear(event);assert.equal(read(event).totals.operations,0);assert.equal(updates.length,2);
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
});

describe("Phase 15 — bounded metadata scans",()=>{
    const {walkBatched}=require("../scanners/boundedWalk");
    const {getFolderMeasurement,getFolderSize}=require("../scanner");
    test("batches are concurrent but capped; depth and entry limits report partial results",async()=>{
        let active=0,peak=0;
        const visit=async target=>{
            active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,1));active--;
            return target==="root"?Array.from({length:40},(_,i)=>String(i)):[];
        };
        const full=await walkBatched("root",visit,{concurrency:8});
        assert.equal(full.visited,41);assert.equal(full.complete,true);assert.equal(peak,8);
        const partial=await walkBatched("root",visit,{maxEntries:12});
        assert.equal(partial.visited,12);assert.equal(partial.complete,false);
        const depth=await walkBatched("root",visit,{maxDepth:0});
        assert.equal(depth.visited,1);assert.equal(depth.complete,false);
        const budget={files:4};
        assert.equal((await walkBatched("root",visit,{budget,budgetLimit:9})).complete,false);assert.equal(budget.files,9);
    });
    test("parallel and sequential measurements agree; hard links and redirected paths are not double counted",async()=>{
        const root=await fs.mkdtemp(path.join(os.tmpdir(),"bounded-folder-"));
        try{
            await fs.mkdir(path.join(root,"dir"));
            await Promise.all(Array.from({length:80},(_,i)=>fs.writeFile(path.join(root,"dir",i+".bin"),Buffer.alloc(32+i))));
            const expected=Array.from({length:80},(_,i)=>32+i).reduce((a,b)=>a+b,0);
            await fs.link(path.join(root,"dir","0.bin"),path.join(root,"hardlink"));
            const sequential=await getFolderMeasurement(root,{concurrency:1});
            const parallel=await getFolderMeasurement(root,{concurrency:16});
            assert.deepEqual(parallel,sequential);assert.deepEqual(parallel,{size:expected,complete:true});
            await fs.symlink(path.join(root,"dir"),path.join(root,"redirect"),"dir");
            const redirected=await getFolderMeasurement(root);
            assert.equal(redirected.size,expected);assert.equal(redirected.complete,false);
            await assert.rejects(getFolderSize(root),/incomplete/);
            const partial=await getFolderMeasurement(root,{maxEntries:9});
            assert.equal(partial.complete,false);assert.ok(partial.size<expected);
        }finally{await fs.rm(root,{recursive:true,force:true});}
    });
});

test("Phase 14 shell: five pages preserve scan state and update local cleanup history without rescanning",async()=>{
    const vm=require("node:vm");
    class Element{
        constructor(){this.children=[];this.dataset={};this.attrs={};this.handlers={};this.hidden=false;this.textContent="";}
        addEventListener(type,fn){this.handlers[type]=fn;}
        setAttribute(key,value){this.attrs[key]=value;}
        removeAttribute(key){delete this.attrs[key];}
        append(...children){this.children.push(...children);}
        replaceChildren(...children){this.children=children;}
        querySelector(tag){return this[tag]||=(new Element());}
    }
    const keys=["overview","cleanup","explorer","history","settings"];
    const nav=keys.map(page=>Object.assign(new Element(),{dataset:{page}}));
    const ids=new Map();
    const get=id=>{if(!ids.has(id))ids.set(id,new Element());return ids.get(id);};
    const document={getElementById:get,querySelectorAll:selector=>selector==="[data-page]"?nav:[],createElement:()=>new Element()};
    let historyCb,clearCalls=0,scans=0;
    const empty={totals:{movedItems:0,movedBytes:0,verifiedUninstalls:0,operations:0},events:[]};
    const api={getCleanupHistory:async()=>empty,onCleanupHistoryUpdated:fn=>{historyCb=fn;},
        clearCleanupHistory:async()=>{clearCalls++;return {cancelled:false,history:empty};},scanPC:async()=>{scans++;}};
    const window={storageAPI:api,scrollTo:()=>{}};
    const ctx=vm.createContext({window,document,formatSize:n=>String(n),console});
    vm.runInContext(await fs.readFile(path.join(__dirname,"../appShell.js"),"utf8"),ctx);
    await new Promise(r=>setImmediate(r));
    window.appShell.scanStarted();
    assert.equal(get("page-cleanup").hidden,false);assert.equal(get("page-overview").hidden,true);
    assert.equal(get("cleanup-empty").hidden,false);
    const result={scanDuration:1000,categories:{apps:[{}],games:[{}],oldPersonalFiles:[{}]},cleanupSummary:{estimatedBytes:200,duplicateBytes:100}};
    window.appShell.updateScanSummary(result);
    assert.equal(get("cleanup-empty").hidden,true);assert.equal(get("dashboard-clean-bytes").textContent,"300");
    for(const [i,page] of keys.entries()){
        nav[i].handlers.click();
        assert.equal(get("page-"+page).hidden,false);
        assert.equal(nav[i].attrs["aria-current"],"page");
    }
    assert.equal(get("deep-storage-panel").open,true);
    result.cleanupSummary.estimatedBytes=0;window.appShell.updateScanSummary(result);
    assert.equal(get("dashboard-clean-bytes").textContent,"100");
    historyCb({totals:{movedItems:1,movedBytes:200,verifiedUninstalls:0,operations:1},events:[{kind:"recycle",at:new Date().toISOString(),count:1,bytes:200}]});
    assert.equal(get("history-items").textContent,"1");assert.equal(get("dashboard-moved").textContent,"200");
    await get("clearCleanupHistoryBtn").handlers.click();
    assert.equal(get("history-items").textContent,"0");assert.equal(clearCalls,1);assert.equal(scans,0);
});
