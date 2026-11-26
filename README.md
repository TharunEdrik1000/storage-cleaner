# Storage Cleaner — Release preparation (Phases 13–16)

Windows Electron app. This is a repaired copy of the original source, not an installed executable.
Keep your original project as a backup. Extract this ZIP into a fresh folder, open that folder in VS Code, and run:

```cmd
npm ci
npm test
npm start
```

If updating an existing folder instead, close Electron first and copy the project source files over the existing ones.
The app now includes electron-builder as a development-only dependency for creating a Windows setup executable. The existing storage-cleaner userData directory is retained; user history is not included in this ZIP. The redundant exploratory Phase 13 For you tab was intentionally not included.

## What's changed
- Removed the accidental Antigravity quota message from the root activityTracker.js forwarder.
- Preserved the single Scan PC workflow and local opt-in activity tracking.
- Reworked Phase 5: Steam shader/staging metadata, named application cache/log directories, crash dumps, archived error reports, old temporary files, known installed Epic staging folders.
- Leftover items are grouped by Protected, Needs Review, or Cleanup Candidate. Unknown ownership and absent manifests are not proof of uninstallation. Many findings intentionally require review.
- Scan warnings and partial sizes are reported. Overlapping leftover paths display their size but are excluded from category totals where already counted.
- Tracking pause guards, serialized atomic history writes, safe text rendering, and verified-path deep scan IPC checks.
- Existing test suite now uses a deterministic Fortnite measurement fixture; new tests exercise real temporary-directory fixtures.

## Verification
Run `npm test` in the project root.
On Windows: click Scan PC; expand Leftover Files & Game Caches; verify Fortnite/VALORANT, shared shader caches, and manually protected apps stay protected when their ownership is known.
Enable tracking, launch an app, pause tracking and ensure activity no longer accumulates. Restart and verify persisted history. Try Deep Scan Size on a known accessible installation.
Scanning is read-only. Activity tracking writes only its local settings/history. Phase 8 adds confirmed Recycle Bin moves, and Phase 9 adds a separate official-uninstaller workflow.

## Limitations
Windows live launcher and Electron GUI behavior must be tested on the target PC. This is not a full drive scan, nor a guarantee of cache ownership. Generic folders, missing manifests, inaccessible roots, unusual reparse points, and incomplete measurements can prevent accurate identification. Size counts are logical file bytes, not necessarily disk space freed. Steam downloads are protected conservatively; only known installed Epic staging paths are inspected. Classification is rule-based, not AI. No unknown file is automatically deleted.

## Phase 6 — Smart cleanup
The latest scan opens on Can clean, with a separate Keep view and Storage details. Results are paginated (8 items per page). Keep has search. The engine does not assume apps with missing activity are unused. Standalone old diagnostic dumps in the known CrashDumps folder may be suggested for optional review; unknown game cache ownership, currently installed apps, active downloads and shared shaders stay out of recommendations. The safety decisions are local rule-based logic, not a trained AI model. Results are a scan-time snapshot. Before Phase 8, this was review-only.

## Old personal files
One Scan PC now also inspects metadata in the current user's Windows Downloads, Documents and Desktop folders (using Electron's known folder paths). The new Old personal files tab has age filters (30, 60, 180, 365 and 730 days; default 30 days), location filtering, search and eight-item pagination. It only lists files or fully measured groups of at least 1 MiB (1,048,576 bytes), sorted largest first. Desktop shortcuts, internet links, hidden entries and obvious credential filenames are excluded without reading contents. Folders containing excluded items cannot be removed as a group; eligible files inside can still appear individually. It groups a fully measured old folder only if it contains no newer files and the age ranges are consistent. Newer or mixed folders are not suggested as a whole. Skipped/partial folders cannot be presented as complete. This age-based scanner reads metadata only; the separate duplicate scan hashes matching content locally. Age is modification age, not last opened or last used. All personal findings are separate from automatic cleanup recommendations. Before Phase 8, this was review-only. The scanner is bounded to 40,000 entries and returns the largest 1,000 findings; it reports incomplete scans and omissions. It is not a full-drive or cloud storage analysis.


## Phase 8 — Select and clean
Use Scan PC, then Can clean or Old personal files. Select individual checkboxes or Select all to select every eligible result in the current filter, including other pages. Unticking Select all clears the selection. Changing tabs or filters resets the selection. Nothing starts selected.

Delete selected (Recycle Bin) opens a native confirmation showing the count, sample names, and approximate size. Cancel is the default. Personal files and folders require your judgment; age does not mean they are useless. Only eligible, fully measured old personal items and standalone old diagnostic dumps are available for this operation. Shared caches, installed apps, games, system components and uncertain leftovers are not removable by this feature. App and game uninstallation is handled separately in Phase 9.

The main process validates opaque scan IDs, rechecks metadata, paths, and diagnostic recommendations, and rejects changed, inaccessible, redirected, overlapping or blocked items. A cleanup scan expires after 30 minutes. No permanent-delete fallback is used. Files are moved through Electron's shell.trashItem; failures are reported individually. Successful moves update the existing results, counters, and drive overview without starting a full scan. Search, age/location filters, and the current tab are preserved; pagination stays on the nearest valid page. Untouched items remain selectable until the original 30-minute scan expiry. Attempted and overlapping invalidated items require a new scan before retrying; failures remain visible with their reasons. File sizes are approximate logical bytes, not freed storage. Recycle Bin items still occupy disk space. Restore from Recycle Bin if needed.

### Windows smoke test
1. Back up your existing project, close Electron, and copy the updated files over your project (or use a fresh extracted folder and npm ci).
2. Run npm test (126 tests expected), then npm start.
3. Scan PC. Open Old personal files. Verify Select all matches all selectable results across pages, and unticking it clears them.
4. Choose only a known disposable old copy of a file. Click Delete selected, then Cancel. Verify it stays in place.
5. Select just that disposable copy again, confirm, and verify it appears in Windows Recycle Bin. Restore it there. Do not empty the Recycle Bin just to test.
6. Verify the current tab and filters remain selected, the moved item disappears, and no full scan starts. Try another disposable old copy without scanning again.
7. Confirm Keep and Storage details have no deletion controls.

Unit tests use temporary fixtures and an injected fake trash operation. Live Windows Electron behavior has not been tested in this development environment.


## Phase 9 — Uninstall apps & games
Run Scan PC, then open the Uninstall apps & games tab. It lists app and game sizes with search, app/game filters and observed-activity filters. Unknown activity never means unused. Older observation means last seen running at least 30 days ago, not proven inactivity. Items marked Keep, shared launchers, drivers, Windows/security components and observed running apps are not offered for removal.

Select a single app and click Uninstall. A native confirmation defaults to Cancel and warns that local files and saves may be permanently removed. The app performs a one-time current-user running-process path check even with activity history disabled; it does not write those observations to history. This is best-effort and cannot identify every process, so close the target manually. Review the prompts and back up needed data.

Supported single, unambiguous Windows Installer registrations launch the standard interactive msiexec /x product-code operation without forcing a restart. Simple registered app-local EXE uninstallers must be signed, have no command arguments and match a verified installation location; no arbitrary registry command is executed. Steam uses its matching registered uninstall action when available. Other cases, including Epic, Riot, Store, grouped/ambiguous installations, unknown paths, or unsupported installer command strings, use the Windows Installed apps UI and display the official launcher instructions when appropriate. There is no automated folder, registry, cache, save or dependency deletion.

After completing or cancelling the vendor uninstaller, click Check installed status. It checks the relevant detection source and registry, not the full PC scan. A previously verified folder must be absent on an accessible drive before a row is removed from the current results. If evidence is incomplete (including remaining folders), it continues to display the app with a status message. Status checks are optional and do not lock the app. Closing an external dialog cannot always be detected, so a request is never presented as an actively running uninstaller. You can continue browsing or reviewing other items, or click Dismiss to hide the status card. Close any previous external installer before launching another. Requests remain independently checkable by app ID. A new full scan is only run manually. A scan is valid for new removal requests for 30 minutes. Disk usage is refreshed using actual drive readings, not by subtracting estimated app sizes.

### Phase 9 Windows smoke test
1. Click Scan PC, then Uninstall apps & games. Search for an app you know and confirm that an app you manually kept (or a currently running game) cannot be launched from this screen.
2. Select a nonessential test application. Click Uninstall, then Cancel; check that it is still listed.
3. If you deliberately want to uninstall a disposable test app, confirm, follow its official uninstaller and click Check installed status. Verify that removal is not claimed merely because an uninstaller opened. Confirm the tab/filters stay unchanged.
4. Verify that other apps and Phase 8 cleanup still work without an automatic full scan.

Automated tests use mock dialogs, processes, installer launches and temporary fixtures. No real apps are uninstalled in these tests. Actual Windows installer/launcher behavior, including permissions and UAC, requires testing on the target PC.

## Phase 10 — Smarter leftover caches
The single Scan PC workflow now includes a Leftover caches tab, with search and Needs review / Can clean / Keep / All detected caches filters. Eligible cache rows have an individual Delete button, using the same main-process Recycle Bin confirmation as Can clean. Ineligible rows display a disabled Review only or Keep button. All detected caches is the default filter, eligible rows first. After cleanup, the current tab, search, status filter and nearest valid page stay unchanged; no full scan is started. It inspects named local application caches and selected game-specific Saved/DerivedDataCache, Saved/ShaderCache and Saved/Logs subfolders, never the whole Saved folder. Steam per-game shader folders show the app ID and a previously observed game name when available. Steam shader folders without matching manifests are review-only, including historically removed games; download staging and shared GPU caches remain protected. Older applications removed before the first scan can be found as possible leftovers but the app cannot recover definitive historical uninstall evidence merely from a folder name.

A separate local leftoverHistory.json file in Electron userData records previously observed installations, names, local paths and narrow cache associations from manual scans, and successful verification of removal through Phase 9. No cache contents, process lists, command lines or cloud data are stored; process activity tracking remains optional. A newly detected installation resets previous removal evidence for that identity. Corrupt history recovers to empty; historical evidence expires for cleanup eligibility after one year. To reset these records, close the app and remove leftoverHistory.json from its userData folder; this does not remove any cached files.

Only known, previously observed, exact cache paths under the current user's Local AppData can enter the new cleanup flow. Supported types are narrowly formatted per-app GPUCache and DerivedDataCache files (.udd or .ddc); owner matching must be unambiguous, the app's installation must previously have been verified removed, the inventory must have no reported phase failure, and all cache files must be unchanged for 30 days or more. Unknown formats, personal files, shared caches, security/system components, recently observed or installed owners and unverified or overlapping paths are excluded.

Before moving a selected eligible cache to the Recycle Bin, source inventory metadata and running paths are rechecked locally. The previous install path must still be absent on an accessible drive; the original file fingerprint is revalidated and every file must match a supported format. These are conservative heuristics and not proof that a file has no value. No automatic deletion, no permanent-delete fallback and no full PC scan after cleanup. Some systems/launchers don't expose comprehensive inventory, and older unknown cache folders may remain review-only. Actual recoverable space is not guaranteed.

Windows check: run npm test and npm start, Scan PC, open Leftover caches and inspect the filters and game-specific folder paths. Confirm ongoing games, their shader caches, save files and settings are not selectable. To test removal history, use only an expendable test app and complete its confirmed uninstall workflow; after another manual scan, previously observed supported caches qualify only if sufficiently old and all checks pass. Tests use synthetic data and fake recycle operations; Windows integration still needs live verification.


## Direct detected-file cleanup

Storage details > Detected files and Leftover caches have a direct Delete… action for each verified eligible file or cache. The same main-process scan allowlist and Recycle Bin confirmation are used; no full scan runs after cleanup. Protected and uncertain locations are labeled Keep or Review only and cannot be removed by the app.

The standard current-user LocalAppData/pip/Cache folder can also be offered as optional cache clearing when its contents match recognized pip HTTP/wheel/selfcheck layouts, it has been unchanged for at least seven days, and the complete folder passes measurement and safety checks. This permission does not apply to arbitrary folders named Cache. No install folders or packages are removed; later pip installs may need to download packages again. A fresh process check blocks cleanup while Python or package-management tools appear to be running, or if process verification fails. This optional action does not increase the Can clean recommendation total. Unknown layouts, game data, system/security components, manually protected apps, partial or redirected paths, and changed files remain ineligible.


## Phase 11 — exact duplicate downloads

Scan PC now includes a local duplicate scan of the current user's Downloads, Documents and Desktop. Files of at least 1 MiB are first grouped by size and then compared using full SHA-256 hashes. Folders of at least 1 MiB must have an identical relative directory structure and file contents, including small files and empty subdirectories. Matching folders are grouped before individual files so their contents are not counted twice. Renamed copies can match; matching names alone are never enough. Links, hard-linked files, excluded/sensitive names, partial folders and installed application paths are not offered as duplicate folders. This is not a full-drive search. The scan is bounded to 40,000 entries, depth 16 and 8 GiB of content reads; notices report incomplete verification. Hashing runs locally, and file contents are not uploaded.

Can clean displays a clearly labeled Duplicate files & folders section above ordinary cleanup suggestions and adds the estimated extra copies to its displayed potential savings. The user must explicitly choose a copy to keep before Delete other copies is enabled. Duplicate selection is separate from the ordinary Select all control. The main process verifies both selected and retained copy contents again after confirmation, rejects selecting every copy, and only moves files to the Recycle Bin. Duplicate paths are excluded from independent old-personal cleanup to prevent bypassing the retained-copy guard. Identical contents do not mean all locations are interchangeable; review paths carefully. Successful removal updates the existing scan and drive totals without another full scan.


## Phase 12 — Deep Storage Analysis

Open the collapsible Deep Storage Analysis panel under Storage Overview. Choose a mounted Windows drive and Analyze drive, or use Choose folder to select a local directory through the native folder picker. This optional, metadata-only scan is separate from the existing single Scan PC cleanup scan so regular cleanup stays quick. Stop analysis cooperatively stops the scan and keeps partial results. The scan bounds are 2,000,000 entries, 200,000 folders, 15 minutes (checked between filesystem batches), and depth 64. Directory scanning is breadth-first, with personal top-level folders prioritized; up to 32 file metadata requests are batched. Progress reports logical bytes measured and discovered folders visited. Unvisited folders are explicitly labeled, not treated as empty. Inaccessible and redirected locations are skipped, repeated hard-linked files are counted once when identifiable, and partial measurements are labeled. Logical file-size totals are not guaranteed to equal drive allocation, reserved space, compressed/sparse file allocation, or inaccessible data.

Click a folder to drill down; click a breadcrumb to return to a parent. The colored storage breakdown and folder-size bars reflect measured logical sizes. The largest 250 immediate subfolders and largest 2,000 individual files outside recognized installations of at least 100 MiB are retained for browsing. Recognized installations appear as one named software entry with the measured total of all owned files (including small components), rather than listing DLLs or game chunks separately. Size thresholds apply to installation totals and standalone files. Nested installations are assigned to the most specific owner, avoiding double counting; partially measured installations are labeled. Large files support the 100 MB, 500 MB and 1 GB binary-size filters, category filters, search by path/name, and pagination. Recognized installed game/app paths receive the corresponding category after a successful PC inventory; otherwise file categories use extensions. Installed games and standalone game-data extensions are combined into Games & game data. Category totals include all measured file sizes, not just files above the large-file filter. No content hashing or upload is done by this analyzer.

To enable deletion, run Scan PC first so application inventory and existing duplicate groups are known, then start Deep Storage Analysis. Only individual verified personal media, documents or archives within the user's Downloads, Documents or Desktop are eligible. Other drive locations and custom folders outside those locations may be inspected read-only. Installed apps, game data, protected directories, executable installers, shortcuts, credentials, known duplicate groups, links and unverified files are not removable here. The native confirmation defaults to Cancel and displays the exact path. Opaque scan IDs and fresh path/metadata checks are required before Recycle Bin removal. The existing duplicate cleanup must be used for known duplicate groups. Direct deletion updates the folder breakdown and existing cleanup results without a full scan; other cleanup operations invalidate the deep snapshot. Session expiry and scan notices may require re-analysis.

### Manual Windows check
1. Run npm test (126 tests) and npm start.
2. Scan PC and expand Deep Storage Analysis. Try a small personal folder first; compare sizes with Explorer properties.
3. Navigate into a subfolder and back. Test 100 MB / 500 MB / 1 GB filters, categories and search.
4. Analyze a drive and try Stop analysis. Partial results should be labeled; compare measured bytes with the drive's usage at analysis.
5. Test a disposable large personal file. Cancel confirmation first, then remove only that test file; verify the Recycle Bin, updated totals, and no full PC rescan.
6. Verify an installed game, duplicate group and system folder cannot use the new delete action.


## Phase 13 — Local cleanup history

The Cleanup history page displays the total number of files/folders moved to the Recycle Bin, their approximate logical sizes, verified uninstall count and the most recent 200 successful operations. A batch that partly succeeds records only the moved items; a cancelled or failed operation records nothing. App uninstalls count only after the existing verification step confirms removal; their listed sizes are not counted as recovered space. These statistics are not a measurement of current disk free space. Restoring items does not adjust historical moved totals. The history is recorded in cleanupHistory.json in the original storage-cleaner userData folder. Only aggregate counts, operation kind and date/time are stored (no filenames, paths or contents). The log writes atomically and persists across restarts; clearing the log requires confirmation and is independent of activity history or protected-app settings. It starts empty for this version; previous cleanup actions cannot be reconstructed reliably.

## Phase 14 — New desktop interface and branding

The dashboard shows live drive capacity and latest scan metrics, with a redesigned local-first brand, custom SVG logo and multi-resolution Windows app icon. Sidebar pages: Overview, Smart cleanup, Storage explorer, Cleanup history, Settings. The existing Scan PC button is the only normal scan entry point. Deep storage analysis remains an optional read-only explorer; the existing cleanup results, select-all behavior, duplicate checks, per-item delete and official uninstall flows are preserved. Navigation keeps the scan result and does not scan again. Activity tracking is located in Settings, remains optional, and uses the same history as before. A full browser smoke test with synthetic fixtures exercised all five pages, the one-button scan, cleanup selection/removal, history updates, tracking switch and navigation without rescanning. It does not replace a live Windows Electron test.

## Phase 15 — Bounded scan performance

Folder-size and leftover-cache measurements now inspect metadata in batches of up to 16 simultaneous tasks (hard cap 32); the implementation avoids recursive unbounded Promise.all, preserves real-path and symlink checks, reports incomplete measurements on errors or limits, and deduplicates hard-linked files for standard folder measurements. General folder measurement stops after 1,000,000 entries / 128 levels / five minutes, with incomplete measurements labeled instead of assumed complete. Leftover-cache limits remain 12,000 entries per path, 80,000 across the scan and depth 8. App identity count checks now use a map instead of repeatedly scanning the app inventory. Deep analysis retains its independent existing safety and coverage rules. A local test fixture with 3,000 files measured the same logical bytes in sequential and batched modes; median measurement time was about 127 ms sequential vs 64 ms batched. These are Linux fixture results, not a promise of the speed of a Windows PC scan.

## Phase 16 — Windows packaging configuration

The project includes an electron-builder x64 NSIS installer configuration with a custom icon, per-user installation, install-directory selection, Start menu and desktop shortcuts. This configuration has been schema-validated, and cross-platform packaging reached the Windows executable stage. The current Linux build host lacks Wine, so the final installer has not been generated or executed here. On the intended Windows PC, use Command Prompt in the project folder:

```cmd
npm ci
npm test
npm start
```

For a setup executable, close the running app and run:

```cmd
npm run dist:win
```

The expected output is dist/Storage-Cleaner-Setup-1.0.0-x64.exe. A portable unpacked Windows directory can be generated with npm run pack:win. The build does not publish or upload the app. No code-signing certificate is configured; a local unsigned installer may show a Windows SmartScreen warning. Do not bypass system security controls; before public distribution, complete Windows testing and arrange appropriate code signing. The installer retains the original storage-cleaner userData folder; no existing history is bundled.

### Final Windows smoke checklist
1. Run npm test (126 tests). Start the app and confirm the five sidebar pages and single Scan PC button.
2. Scan PC and confirm actual drives, apps, caches, old personal files and duplicate groups. Switch pages without rescanning.
3. Use a disposable personal file and confirm it is moved only after confirmation; check the Recycle Bin and history entry. Cancel a second cleanup and verify no history is added. Verify no protected app is offered for removal.
4. Close and reopen the app; verify activity settings, manual app protection and cleanup history persist.
5. Verify the deep explorer's category and size filters, installed-software grouping and stop-analysis action. Measure scan duration on the real PC; compare with the older version.
6. Build the installer on Windows, test installation/uninstallation in a disposable Windows environment, confirm shortcut and icon, and verify a previously saved local history is retained. Do not publish an untested installer.
