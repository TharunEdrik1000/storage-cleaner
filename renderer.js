/**
 * renderer.js
 * Handles all UI interactions:
 *   - Loading and displaying drive storage info
 *   - Triggering a full PC scan with live progress updates
 *   - Rendering categorised, expandable results with:
 *       • grouped application versions  (#1)
 *       • collapsed Epic add-on content  (#3)
 *       • distinct size labels (verified / estimated / unknown)  (#12)
 *       • path status indicators  (#13)
 *       • system components category  (#8)
 *       • Last Updated shown separately from Install Date  (#10)
 *       • grouped Microsoft Office language variants
 *       • grouped launcher stubs (e.g. VALORANT Epic wrapper under Riot game)
 *       • optional on-demand deep folder-size scanning
 */

"use strict";

// ── Formatting helpers ─────────────────────────────────────────────────────────

/**
 * Format a byte count into a human-readable GB or MB string.
 * @param {number} bytes
 * @returns {string}
 */
function formatSize(bytes) {
    if (!bytes || isNaN(bytes)) return "0 MB";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KB";
    if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + " GB";
    return (bytes / 1024 ** 2).toFixed(2) + " MB";
}

/**
 * Sum the `size` field of all items in an array.
 * @param {Array<{size: number}>} items
 * @returns {number}
 */
function totalSize(items) {
    return items.reduce((sum, item) => sum + (item.countedSize ?? item.size ?? 0), 0);
}

/**
 * Format observed millisecond runtime into a human-readable duration string.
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

// ── Activity Tracking State ───────────────────────────────────────────────────

let currentActivityData = {
    history: {},
    activeIds: new Set(),
    protectedAppIds: new Set(),
    trackingEnabled: false
};

let refreshUninstallView=null;
let applyExternalCleanup=null;
function updateActivityState(data) {
    if (!data) return;
    currentActivityData.history = data.history || {};
    currentActivityData.activeIds = new Set(data.activeIds || []);
    currentActivityData.protectedAppIds = new Set(data.protectedAppIds || []);
    currentActivityData.trackingEnabled = Boolean(data.trackingEnabled);

    const toggle = document.getElementById("trackingToggle");
    if (toggle) {
        toggle.checked = currentActivityData.trackingEnabled;
    }

    const indicator = document.getElementById("trackingStatusIndicator");
    if (indicator) {
        if (data.trackingError) {
            indicator.textContent = "Status: Activity check failed; will retry";
            indicator.style.color = "#fbbf24";
        } else if (currentActivityData.trackingEnabled) {
            indicator.textContent = "Status: Tracking active (checking processes every 60s)";
            indicator.style.color = "#34d399";
        } else {
            indicator.textContent = "Status: Tracking disabled";
            indicator.style.color = "#6b7280";
        }
    }
    refreshUninstallView?.();
}

function updateCardActivity(card, item) {
    if (!card || !item) return;

    const isProtected = item.id && currentActivityData.protectedAppIds.has(item.id);

    // Update or create badge in badge row
    const badgeRow = card.querySelector(".badge-row");
    if (item.protected && badgeRow && !badgeRow.querySelector('[data-role="system-protected"]')) {
        const badge = document.createElement("span");
        badge.className = "badge protected-badge";
        badge.dataset.role = "system-protected";
        badge.textContent = "🔒 System Protected";
        badgeRow.appendChild(badge);
    }
    let protBadge = card.querySelector('[data-role="manual-protect-badge"]');
    if (isProtected) {
        if (!protBadge && badgeRow) {
            protBadge = document.createElement("span");
            protBadge.className = "badge badge-manual-protected";
            protBadge.textContent = "🛡️ Protected";
            protBadge.setAttribute("data-role", "manual-protect-badge");
            badgeRow.appendChild(protBadge);
        }
    } else if (protBadge) {
        protBadge.remove();
    }

    const activityBox = card.querySelector(".activity-box");
    if (!activityBox) return;

    activityBox.replaceChildren();

    const statsWrap = document.createElement("div");
    statsWrap.className = "activity-stats";

    const isRunning = item.id && currentActivityData.activeIds.has(item.id);
    const historyRec = (item.id && currentActivityData.history) ? currentActivityData.history[item.id] : null;

    const statusSpan = document.createElement("span");
    if (isRunning) {
        statusSpan.className = "status-running";
        statusSpan.textContent = "🟢 Running";
    } else if (historyRec && historyRec.lastSeen) {
        statusSpan.className = "status-inactive";
        statusSpan.textContent = "⚪ Not observed running";
    } else {
        statusSpan.className = "status-unknown";
        statusSpan.textContent = "⚪ Activity: Unknown (Not observed)";
    }
    statsWrap.appendChild(statusSpan);

    if (historyRec && historyRec.lastSeen) {
        const lastEl = document.createElement("span");
        lastEl.textContent = `Last observed: ${formatLastObserved(historyRec.lastSeen)}`;
        statsWrap.appendChild(lastEl);

        const sessEl = document.createElement("span");
        sessEl.textContent = `Sessions: ${historyRec.observedSessions || 0}`;
        statsWrap.appendChild(sessEl);

        const durEl = document.createElement("span");
        durEl.textContent = `Observed runtime: ${formatObservedDuration(historyRec.observedMs || 0)}`;
        statsWrap.appendChild(durEl);
    }

    const protectBtn = document.createElement("button");
    protectBtn.type = "button";
    protectBtn.className = "protect-btn" + (isProtected ? " active" : "");
    protectBtn.textContent = isProtected ? "🛡️ Unprotect App" : "🛡️ Protect App";
    protectBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!item.id) return;
        try {
            await window.storageAPI.toggleProtectApp(item.id);
        } catch (err) {
            console.error("Failed to toggle protect app:", err);
        }
    });

    activityBox.appendChild(statsWrap);
    if (!item.protected) activityBox.appendChild(protectBtn);
}

function refreshAllCardsActivity() {
    const cards = document.querySelectorAll(".card[data-app-id]");
    for (const card of cards) {
        if (card._itemData) {
            updateCardActivity(card, card._itemData);
        }
    }
}

// ── Source / size badges ───────────────────────────────────────────────────────

const SOURCE_LABELS = {
    epic:     "Epic",
    steam:    "Steam",
    riot:     "Riot",
    msstore:  "MS Store",
    registry: "Registry",
    system:   "System"
};

/** Create a coloured source badge element. */
function makeSourceBadge(source) {
    const span = document.createElement("span");
    span.className = `badge source-badge-${source || "registry"}`;
    span.textContent = SOURCE_LABELS[source] || source || "Registry";
    return span;
}

/**
 * Render the size line for an entry with optional on-demand deep measurement.
 *
 * @param {object} item
 * @returns {DocumentFragment}
 */
function makeSizeFragment(item) {
    const frag = document.createDocumentFragment();

    const sizeLine = document.createElement("p");

    function renderSizeContent() {
        sizeLine.replaceChildren();

        if (item.size > 0) {
            const sizeClass = {
                verified:  "size-verified",
                estimated: "size-estimated",
                unknown:   "size-unknown"
            }[item.sizeKind] || "size-estimated";

            const sizeLabel = {
                verified:  "Size",
                estimated: "Estimated size",
                unknown:   "Size (approx.)"
            }[item.sizeKind] || "Estimated size";

            const span = document.createElement("span");
            span.className = sizeClass;
            span.textContent = `${sizeLabel}: ${formatSize(item.size)}`;
            sizeLine.appendChild(span);

            if (item.sharedFolderMeasured) {
                const note = document.createElement("span");
                note.className = "size-estimated";
                note.textContent = " (shared folder measured once)";
                sizeLine.appendChild(note);
            }
        } else {
            const span = document.createElement("span");
            span.className = "size-unknown";
            span.textContent = "Size: Unknown";
            sizeLine.appendChild(span);

            // Optional deeper folder-size scanning on demand
            if (item.location && item.pathStatus === "verified" && window.storageAPI.measureFolder) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "measure-btn";
                btn.textContent = "📊 Deep Scan Size";

                btn.addEventListener("click", async (e) => {
                    e.stopPropagation();
                    btn.disabled = true;
                    btn.textContent = "Scanning...";

                    try {
                        const bytes = await window.storageAPI.measureFolder(item.location);
                        if (bytes > 0) {
                            item.size = bytes;
                            item.sizeKind = "verified";
                            renderSizeContent();
                        } else {
                            btn.textContent = "Inaccessible / 0 B";
                            btn.disabled = true;
                        }
                    } catch {
                        btn.textContent = "Failed";
                    }
                });

                sizeLine.appendChild(btn);
            }
        }
    }

    renderSizeContent();
    frag.appendChild(sizeLine);

    // Show lastUpdated as a separate labelled field for Steam entries
    if (item.lastUpdated && item.lastUpdated !== "Unknown") {
        const luLine = document.createElement("p");
        luLine.textContent = `Last Updated: ${item.lastUpdated}`;
        frag.appendChild(luLine);
    }

    return frag;
}

// ── Storage Overview ───────────────────────────────────────────────────────────

/**
 * Fetch drive info from the main process and render a card per drive.
 */
async function loadStorage() {
    const container=document.getElementById("storage");
    let drives;
    try{drives=await window.storageAPI.getStorage();}
    catch(err){container.textContent="Could not read drive usage: "+(err.message||String(err));return;}
    container.replaceChildren();
    if(!drives.length){container.textContent="No accessible drives found.";return;}
    for (const drive of drives) {
        const card=document.createElement("div");card.className="card drive-card";
        const titleRow=document.createElement("div");titleRow.className="drive-heading";
        const identity=document.createElement("div");identity.className="drive-title";
        const icon=document.createElement("span");icon.className="drive-icon";icon.textContent="▰";
        const title=document.createElement("h3");title.textContent=drive.mount+" · Local drive";
        identity.append(icon,title);
        const use=Number.isFinite(drive.use)?Math.max(0,Math.min(100,drive.use)):drive.size>0?Math.min(100,100*drive.used/drive.size):0;
        const badge=document.createElement("span");badge.className="drive-full"+(use>=90?" high":"");badge.textContent=Math.round(use)+"% used";
        titleRow.append(identity,badge);
        const capacity=document.createElement("div");capacity.className="drive-space";
        const used=document.createElement("strong");used.textContent=formatSize(drive.used);
        const total=document.createElement("span");total.textContent="of "+formatSize(drive.size)+" used";
        capacity.append(used,total);
        const bar=document.createElement("progress");bar.max=100;bar.value=use;bar.setAttribute("aria-label","Storage used on "+drive.mount);
        const legend=document.createElement("div");legend.className="drive-legend";
        const usedLabel=document.createElement("span");usedLabel.textContent="Used storage";
        const freeLabel=document.createElement("span");freeLabel.textContent=formatSize(Math.max(0,drive.size-drive.used))+" free";
        legend.append(usedLabel,freeLabel);card.append(titleRow,capacity,bar,legend);container.appendChild(card);
    }
}

// ── Scan progress handler ──────────────────────────────────────────────────────

function handleProgress(data) {
    const phaseLabel = document.getElementById("phase-label");
    const progressEl = document.getElementById("scan-progress");

    if (data.event === "phase-start") {
        const { phase, index, total } = data.payload;
        phaseLabel.textContent = `Scanning: ${phase} (${index + 1}/${total})`;
        progressEl.max   = total;
        progressEl.value = index;
    } else if (data.event === "phase-done") {
        const { phase, count, error } = data.payload;
        progressEl.value = Number(progressEl.value) + 1;
        if (error) {
            phaseLabel.textContent = `⚠️ ${phase} failed — continuing…`;
        } else {
            phaseLabel.textContent = `✔ ${phase} — ${count} item(s) found`;
        }
    }
}

// ── Result rendering ───────────────────────────────────────────────────────────

function makeCategorySection(emoji, title, count, bytes, items, renderItem, startCollapsed = false) {
    const section = document.createElement("div");
    section.className = "category-section";

    const header = document.createElement("div");
    header.className = "category-header";

    const titleEl = document.createElement("span");
    titleEl.className = "category-title";
    titleEl.textContent = `${emoji} ${title}`;

    const countBadge = document.createElement("span");
    countBadge.className = "count-badge";
    countBadge.textContent = count;

    const sizeBadge = document.createElement("span");
    sizeBadge.className = "size-badge";
    sizeBadge.textContent = bytes > 0 ? formatSize(bytes) : "";

    const chevron = document.createElement("span");
    chevron.className = "chevron" + (startCollapsed ? " collapsed" : "");
    chevron.textContent = "▼";

    header.append(titleEl, countBadge, sizeBadge, chevron);

    const body = document.createElement("div");
    body.className = "category-body" + (startCollapsed ? " hidden" : "");

    if (items.length === 0) {
        const empty = document.createElement("p");
        empty.style.color   = "#6b7280";
        empty.style.padding = "12px 0";
        empty.textContent   = "No items found.";
        body.appendChild(empty);
    } else {
        for (const item of items) body.appendChild(renderItem(item));
    }

    header.addEventListener("click", () => {
        const collapsed = body.classList.toggle("hidden");
        chevron.classList.toggle("collapsed", collapsed);
    });

    section.append(header, body);
    return section;
}

/**
 * Render a card for an application or game.
 */
function renderAppOrGameCard(item) {
    const card = document.createElement("div");
    card.className = "card";
    card.setAttribute("data-app-id", item.id || "");
    card._itemData = item;

    // ── Title ──────────────────────────────────────────────────────────────────
    const title = document.createElement("h3");
    title.textContent = item.name || "Unknown";

    // ── Badge row ──────────────────────────────────────────────────────────────
    const badgeRow = document.createElement("p");
    badgeRow.className = "badge-row";
    badgeRow.style.margin = "4px 0 6px";

    const sources = item.sources || [item.source];
    for (const s of sources) badgeRow.appendChild(makeSourceBadge(s));

    if (item.isDevelopmentApp) {
        const devBadge = document.createElement("span");
        devBadge.className = "badge badge-development";
        devBadge.textContent = "🛠️ Development";
        badgeRow.appendChild(devBadge);
    }

    // ── Language variants row (e.g. Microsoft Office) ──────────────────────────
    let langRow = null;
    if (Array.isArray(item.languageVariants) && item.languageVariants.length > 0) {
        langRow = document.createElement("div");
        langRow.style.margin = "4px 0";
        const label = document.createElement("small");
        label.style.marginRight = "6px";
        label.textContent = "Languages: ";
        langRow.appendChild(label);

        for (const lang of item.languageVariants) {
            const pill = document.createElement("span");
            pill.className = "lang-pill";
            pill.textContent = lang + " ";
            langRow.appendChild(pill);
        }
    }

    // ── Versions row ───────────────────────────────────────────────────────────
    let versionsRow = null;
    const versions = item.versions || (item.version && item.version !== "Unknown" ? [item.version] : []);
    if (versions.length > 1) {
        versionsRow = document.createElement("div");
        versionsRow.className = "versions-row";
        for (const v of versions) {
            const pill = document.createElement("span");
            pill.className   = "version-pill";
            pill.textContent = v;
            versionsRow.appendChild(pill);
        }
    } else if (versions.length === 1 && versions[0] !== "Unknown") {
        const vEl = document.createElement("p");
        vEl.textContent = `Version: ${versions[0]}`;
        versionsRow = vEl;
    }

    // ── Size + Last Updated ────────────────────────────────────────────────────
    const sizeFragment = makeSizeFragment(item);

    // ── Publisher / Install Date ───────────────────────────────────────────────
    const publisher = document.createElement("p");
    publisher.textContent = `Publisher: ${item.publisher || "Unknown"}`;

    const dateEl = document.createElement("p");
    dateEl.textContent = `Installed: ${item.installDate || "Unknown"}`;

    // ── Location + path status ─────────────────────────────────────────────────
    const locWrap = document.createElement("div");

    const locationEl = document.createElement("small");
    locationEl.textContent = item.location || "Installation location unknown";
    locWrap.appendChild(locationEl);

    if (item.pathStatus === "inaccessible" && item.location) {
        const warn = document.createElement("span");
        warn.className   = "path-inaccessible";
        warn.textContent = " ⚠ Path inaccessible (may still be installed)";
        locWrap.appendChild(warn);
    } else if (item.pathStatus === "verified") {
        const ok = document.createElement("span");
        ok.className   = "path-verified";
        ok.textContent = " ✔";
        locWrap.appendChild(ok);
    }

    // ── Launcher stubs (e.g. VALORANT Epic wrapper) ───────────────────────────
    let stubSection = null;
    if (Array.isArray(item.launcherStubs) && item.launcherStubs.length > 0) {
        stubSection = document.createElement("div");
        stubSection.className = "stub-box";

        const stubTitle = document.createElement("div");
        stubTitle.style.fontWeight = "bold";
        stubTitle.style.marginBottom = "4px";
        stubTitle.textContent = "📦 Associated Launcher Stubs:";
        stubSection.appendChild(stubTitle);

        for (const stub of item.launcherStubs) {
            const line = document.createElement("div");
            line.textContent = `• ${stub.name} (${formatSize(stub.size)}) — ${stub.location}`;
            stubSection.appendChild(line);
        }
    }

    // ── Epic Add-on content list ───────────────────────────────────────────────
    let addOnSection = null;
    if (Array.isArray(item.addOns) && item.addOns.length > 0) {
        addOnSection = document.createElement("div");

        const toggle = document.createElement("span");
        toggle.className   = "addon-toggle";
        toggle.textContent = `▶ ${item.addOns.length} included add-on(s)`;
        addOnSection.appendChild(toggle);

        const list = document.createElement("div");
        list.className = "addon-list hidden";

        for (const addon of item.addOns) {
            const line = document.createElement("div");
            line.className   = "addon-item";
            const sizeStr = addon.size > 0 ? ` — ${formatSize(addon.size)}` : "";
            line.textContent = `• ${addon.name}${sizeStr}`;
            list.appendChild(line);
        }

        toggle.addEventListener("click", e => {
            e.stopPropagation();
            const hidden = list.classList.toggle("hidden");
            toggle.textContent = `${hidden ? "▶" : "▼"} ${item.addOns.length} included add-on(s)`;
        });

        addOnSection.appendChild(list);
    }

    // ── Assemble card ──────────────────────────────────────────────────────────
    card.append(title, badgeRow);
    if (langRow) card.appendChild(langRow);
    if (versionsRow) card.appendChild(versionsRow);
    card.appendChild(sizeFragment);
    card.append(publisher, dateEl, locWrap);
    if (stubSection) card.appendChild(stubSection);
    if (addOnSection) card.appendChild(addOnSection);

    // ── Activity tracking box ──────────────────────────────────────────────────
    const activityBox = document.createElement("div");
    activityBox.className = "activity-box";
    card.appendChild(activityBox);

    updateCardActivity(card, item);

    return card;
}

/**
 * Render a card for a cache / temp files entry.
 */
function renderCacheCard(item) {
    const card = document.createElement("div");
    card.className = "card";

    const titleRow = document.createElement("div");
    titleRow.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:6px;";

    const title = document.createElement("h3");
    title.style.margin  = "0";
    title.textContent   = item.name;
    titleRow.appendChild(title);

    if (item.protected) {
        const badge = document.createElement("span");
        badge.className   = "badge protected-badge";
        badge.textContent = "🔒 Protected";
        titleRow.appendChild(badge);
    }

    const size = document.createElement("p");
    size.textContent = (item.sizeKind === "partial" ? "Partial size: " : "") + formatSize(item.size);

    const loc = document.createElement("small");
    loc.textContent = item.path;

    card.append(titleRow, size, loc);
    return card;
}

/**
 * Render a card for a leftover / game cache entry.
 */
function renderLeftoverCard(item) {
    const card = document.createElement("div");
    card.className = "card";

    // ── Title Row ──────────────────────────────────────────────────────────────
    const titleRow = document.createElement("div");
    titleRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap;";

    const title = document.createElement("h3");
    title.style.margin = "0";
    title.textContent = item.name || "Leftover Item";
    titleRow.appendChild(title);

    const badgeGroup = document.createElement("div");
    badgeGroup.style.display = "flex";
    badgeGroup.style.gap = "6px";
    badgeGroup.style.alignItems = "center";

    // Category Badge
    const catBadge = document.createElement("span");
    if (item.category === "Protected") {
        catBadge.className = "badge protected-badge";
        catBadge.textContent = "🔒 Protected";
    } else if (item.category === "Cleanup Candidate") {
        catBadge.className = "badge badge-cleanup-candidate";
        catBadge.textContent = "🧹 Cleanup Candidate";
    } else {
        catBadge.className = "badge badge-needs-review";
        catBadge.textContent = "⚠️ Needs Review";
    }
    badgeGroup.appendChild(catBadge);

    // Confidence Badge
    if (item.confidence) {
        const confBadge = document.createElement("span");
        confBadge.className = `badge badge-confidence-${item.confidence}`;
        confBadge.textContent = `${item.confidence.toUpperCase()} CONFIDENCE`;
        badgeGroup.appendChild(confBadge);
    }

    titleRow.appendChild(badgeGroup);

    // ── Details Row: Size & Modified ──────────────────────────────────────────
    const metaRow = document.createElement("p");
    metaRow.style.margin = "4px 0";

    const sizeSpan = document.createElement("span");
    sizeSpan.className = "size-verified";
    sizeSpan.textContent = `${item.sizeKind === "partial" ? "Partial size" : "Size"}: ${formatSize(item.size)}`;
    metaRow.appendChild(sizeSpan);

    if (item.modified && item.modified !== "Unknown") {
        const modSpan = document.createElement("span");
        modSpan.style.marginLeft = "12px";
        modSpan.style.color = "#9ca3af";
        modSpan.textContent = `Modified: ${item.modified}`;
        metaRow.appendChild(modSpan);
    }

    // ── Possible Owner ────────────────────────────────────────────────────────
    const ownerEl = document.createElement("p");
    ownerEl.style.margin = "2px 0";
    ownerEl.textContent = "Possible Owner: " + (item.possibleOwner || "Unknown");

    // ── Classification Reason ─────────────────────────────────────────────────
    const reasonEl = document.createElement("p");
    reasonEl.style.margin = "2px 0 6px";
    reasonEl.textContent = "Reason: " + (item.reason || "Detected residual cache");

    // ── Path ──────────────────────────────────────────────────────────────────
    const loc = document.createElement("small");
    loc.textContent = item.path;

    card.append(titleRow, metaRow, ownerEl, reasonEl, loc);
    if (item._doubleCountNote) {
        const note = document.createElement("small");
        note.textContent = item._doubleCountNote;
        card.appendChild(note);
    }
    return card;
}

/**
 * Render the full scan result into #scan-results.
 */
function pagedList(container, items, renderItem, emptyMessage, initialPage=0) {
    const pageSize = 8;
    let page = Math.max(0,Math.min(initialPage,Math.ceil(items.length/pageSize)-1));
    function refresh() {
        container.replaceChildren();
        if (!items.length) {
            const empty = document.createElement("p");
            empty.className = "muted-message";
            empty.textContent = emptyMessage;
            container.appendChild(empty);
            return;
        }
        const start = page * pageSize;
        for (const item of items.slice(start, start + pageSize)) container.appendChild(renderItem(item));
        const nav = document.createElement("div");
        nav.className = "result-pagination";
        const prev = document.createElement("button");
        prev.className = "secondary-btn"; prev.textContent = "Previous"; prev.disabled = page === 0;
        prev.onclick = () => { page--; refresh(); };
        const next = document.createElement("button");
        next.className = "secondary-btn"; next.textContent = "Next"; next.disabled = start + pageSize >= items.length;
        next.onclick = () => { page++; refresh(); };
        const status = document.createElement("span");
        status.textContent = `${start+1}–${Math.min(start+pageSize,items.length)} of ${items.length}`;
        nav.append(prev,status,next); container.appendChild(nav);
    }
    refresh();
    return ()=>page;
}
let cleanupUiBusy=false;
function renderSelectableList(list,items,emptyMessage,{onCleanup,initialPage=0}={}) {
    list.replaceChildren();
    const eligible=items.filter(i=>i.cleanupId);
    const selected=new Set();
    const boxes=new Map();
    const toolbar=document.createElement("div");toolbar.className="cleanup-selection-bar";
    const selectLabel=document.createElement("label");
    const all=document.createElement("input");all.type="checkbox";
    selectLabel.append(all,document.createTextNode(" Select all ("+eligible.length+" available)"));
    const total=document.createElement("span");total.className="selected-total";
    const move=document.createElement("button");move.type="button";move.className="cleanup-delete";move.textContent="Delete selected (Recycle Bin)";
    const results=document.createElement("div");
    let busy=false;
    function update(){
        all.checked=eligible.length>0&&selected.size===eligible.length;
        all.indeterminate=selected.size>0&&selected.size<eligible.length;
        all.disabled=busy||!eligible.length;
        move.disabled=busy||!selected.size;
        total.textContent=selected.size+" selected · "+formatSize(eligible.reduce((n,i)=>n+(selected.has(i.cleanupId)?i.size:0),0));
        for(const [id,box] of boxes) {box.checked=selected.has(id);box.disabled=busy;}
    }
    all.onchange=()=>{selected.clear();if(all.checked)for(const item of eligible)selected.add(item.cleanupId);update();};
    move.onclick=async()=>{
        if(busy||cleanupUiBusy||!selected.size)return;
        busy=true;cleanupUiBusy=true;update();
        const scanBtn=document.getElementById("scanPC");
        scanBtn.disabled=true;
        const filters=[...list.parentElement.querySelectorAll(".personal-filters input,.personal-filters select")];
        for(const control of filters)control.disabled=true;
        let completed=null;
        try{
            const out=await window.storageAPI.recycleSelected([...selected]);
            if(out.cancelled)return;
            const report=document.getElementById("cleanup-report");
            report.replaceChildren();report.style.display="block";
            const title=document.createElement("h3");
            title.textContent=out.moved.length+" moved to Recycle Bin · "+out.failed.length+" not moved";
            report.appendChild(title);
            const detail=document.createElement("p");
            detail.textContent="Files can usually be restored from the Recycle Bin. Disk space is not reclaimed until it is emptied.";
            report.appendChild(detail);
            for(const failure of out.failed){
                const p=document.createElement("p");p.textContent=failure.name+": "+failure.message;report.appendChild(p);
            }
            // Keep the current tab and filters. Only the affected results change.
            completed=out;
        }catch(err){
            const report=document.getElementById("cleanup-report");
            report.textContent="Cleanup not completed: "+err.message;report.style.display="block";
        }finally{
            busy=false;cleanupUiBusy=false;scanBtn.disabled=false;
            for(const control of filters)control.disabled=false;
            update();
        }
        if(completed){
            onCleanup(completed,getPage());
            loadStorage().catch(console.error); // Drive totals only, not a PC scan.
        }
    };
    toolbar.append(selectLabel,total,move);
    list.append(toolbar,results);
    const getPage=pagedList(results,items,item=>{
        const row=renderDecisionRow(item);
        if(item.cleanupId){
            const box=document.createElement("input");box.type="checkbox";box.className="cleanup-check";
            box.setAttribute("aria-label","Select "+item.name);box.checked=selected.has(item.cleanupId);box.disabled=busy;
            boxes.set(item.cleanupId,box);
            box.onchange=()=>{if(box.checked)selected.add(item.cleanupId);else selected.delete(item.cleanupId);update();};
            row.prepend(box);
        }else{
            const note=document.createElement("small");note.textContent=item.cleanupError?"Not moved: "+item.cleanupError+" (Scan PC to recheck.)":"Not available for cleanup in this scan";
            row.querySelector(".decision-info").appendChild(note);
        }
        return row;
    },emptyMessage,initialPage);
    update();
}
function renderDecisionRow(item) {
    const row = document.createElement("div");
    row.className = "decision-row";
    const info=document.createElement("div");
    info.className="decision-info";
    const title=document.createElement("h3"); title.textContent=item.name || "Unknown item";
    const reason=document.createElement("p"); reason.textContent=item.explanation;
    info.append(title,reason);
    if(item.evidenceLabel){
        const detail=document.createElement("small");
        detail.textContent=item.evidenceLabel+(Number.isFinite(item.ageDays)?" · Last modified "+item.ageDays+" days ago":"");
        info.appendChild(detail);
    }
    if(item.path || item.location) {
        const details=document.createElement("details");
        const summary=document.createElement("summary"); summary.textContent="File location";
        const loc=document.createElement("small"); loc.textContent=item.path || item.location;
        details.append(summary,loc); info.appendChild(details);
    }
    const size=document.createElement("strong");
    size.textContent=item.size>0 ? (item.sizeKind==="partial"?"Partial: ":item.sizeKind==="estimated"?"Est. ":"")+formatSize(item.size) : "Unknown size";
    row.append(info,size);
    return row;
}
function renderResults(result) {
    refreshUninstallView=null;
    const container = document.getElementById("scan-results");
    container.style.display = "block";
    container.replaceChildren();
    const categories = result.categories;
    const summary = result.cleanupSummary ||= {canClean:[],keep:[],estimatedBytes:0};
    const durationEl = document.createElement("p");
    durationEl.className="muted-message";
    durationEl.textContent=`Scan completed in ${(result.scanDuration/1000).toFixed(1)}s`;
    container.appendChild(durationEl);

    const panel=document.createElement("section");
    panel.className="cleanup-panel";
    const heading=document.createElement("h2"); heading.textContent="Smart cleanup";
    const sub=document.createElement("p"); sub.className="muted-message";
    sub.textContent="Choose what to remove. Nothing is selected automatically. Selected files can be moved to the Recycle Bin after confirmation.";
    const metrics=document.createElement("div"); metrics.className="decision-metrics";
    function refreshMetrics(){
        metrics.replaceChildren();
        for(const [label,value,css] of [["Can clean · estimated",formatSize(summary.estimatedBytes+(summary.duplicateBytes||0)),"clean-metric"],
            ["Old personal files",(categories.oldPersonalFiles||[]).length+" found","keep-metric"],["Keep for now",summary.keep.length+" items","keep-metric"]]){
            const metric=document.createElement("div"); metric.className="decision-metric "+css;
            const caption=document.createElement("span"); caption.textContent=label;
            const number=document.createElement("strong"); number.textContent=value;
            metric.append(caption,number); metrics.appendChild(metric);
        }
        window.appShell?.updateScanSummary(result);
    }
    refreshMetrics();
    function updateAfterCleanup(out){
        applyCleanupOutcome(result,out);
        refreshMetrics();
    }
    const tabBar=document.createElement("div"); tabBar.className="result-tabs"; tabBar.setAttribute("role","tablist");
    const content=document.createElement("div"); content.className="result-tab-content";
    const tabs=[["clean","Can clean"],["personal","Old personal files"],["leftover","Leftover caches"],["uninstall","Uninstall apps & games"],["keep","Keep"],["inventory","Storage details"]];
    const buttons=new Map();
    let tab="clean";
    const pendingUninstalls=new Map();
    const uninstallNotes=new Map();
    function findFileCandidate(item){
        if(item.category==="Protected"||item.protected||item.cleanupError)return null;
        if(item.manualCacheFormat&&item.cleanupId)return item;
        return summary.canClean.find(i=>i.cleanupId&&i.path===item.path)||null;
    }
    function renderFileAction(item,candidate,remove){
        const state=item.category==="Protected"||item.protected?"Keep":
            candidate?(candidate.manualCacheFormat?"Optional cache":"Can clean"):"Review only";
        const row=renderDecisionRow({...item,explanation:state+" — "+(item.cleanupError?"Not moved: "+item.cleanupError:item.reason||"Detected file")});
        const btn=document.createElement("button");btn.type="button";
        btn.className=candidate?"cleanup-delete":"secondary-btn";
        btn.textContent=candidate?"Delete…":state;
        btn.disabled=!candidate;
        if(candidate){
            btn.setAttribute("aria-label","Delete "+(item.cacheKind?"cache ":"file ")+item.name+" (Recycle Bin)");
            btn.onclick=()=>remove(candidate);
        }else btn.title=item.cleanupError||item.reason||"Not eligible for cleanup";
        row.appendChild(btn);return row;
    }
    async function removeDetectedFile(candidate,{list,controls,message,getPage,refresh}){
        if(cleanupUiBusy||!candidate.cleanupId)return;
        const visible=(categories.leftovers||[]).find(i=>i.path===candidate.path);
        if(!visible||findFileCandidate(visible)?.cleanupId!==candidate.cleanupId)return;
        cleanupUiBusy=true;
        const allControls=[document.getElementById("scanPC"),...controls,...list.querySelectorAll("button")];
        const previous=allControls.map(control=>control.disabled);
        allControls.forEach(control=>control.disabled=true);
        const page=getPage();
        message.textContent="Checking selected file…";
        try{
            const out=await window.storageAPI.recycleSelected([candidate.cleanupId]);
            if(out.cancelled){message.textContent="Deletion cancelled. Nothing was moved.";return;}
            updateAfterCleanup(out);
            if(out.moved.length){
                message.textContent=candidate.name+" moved to Recycle Bin. Space is not reclaimed until the bin is emptied.";
                loadStorage().catch(console.error);
            }else{
                message.textContent="Not moved: "+(out.failed[0]?.message||"Cleanup could not be completed.")+" Scan PC to recheck if needed.";
            }
        }catch(err){
            message.textContent="Cleanup not completed: "+(err.message||String(err));
        }finally{
            cleanupUiBusy=false;
            allControls.forEach((control,i)=>control.disabled=previous[i]);
            refresh(page);
        }
    }
    applyExternalCleanup=out=>{updateAfterCleanup(out);openTab(tab);};
    function openTab(next) {
        if(cleanupUiBusy)return;
        refreshUninstallView=null;
        tab=next;
        for(const [id,btn] of buttons) { btn.classList.toggle("active",id===tab); btn.setAttribute("aria-selected",String(id===tab)); }
        content.replaceChildren();
        const explanation=document.createElement("p"); explanation.className="muted-message";
        const list=document.createElement("div");
        if(tab==="clean") {
            explanation.textContent="Optional cleanup suggestions. Review before removing files; nothing here is required to be deleted.";
            const personalNotice=document.createElement("button");personalNotice.className="secondary-btn";
            personalNotice.textContent="Review old personal files ("+(categories.oldPersonalFiles||[]).length+")";
            personalNotice.onclick=()=>openTab("personal");
            const duplicates=document.createElement("div");
            content.append(explanation,personalNotice,duplicates,list);
            function showDuplicates(page=0){
                duplicates.replaceChildren();
                const title=document.createElement("h3");title.textContent="Duplicate files & folders";
                const eligibleGroups=(categories.duplicateGroups||[]).filter(g=>g.copies.length>=2);
                const extra=eligibleGroups.reduce((n,g)=>n+Math.max(0,g.copies.filter(c=>c.cleanupId).length-1)*g.size,0);
                const info=document.createElement("p");info.className="muted-message";
                info.textContent=eligibleGroups.length+" duplicate groups · "+formatSize(extra)+" estimated extra copies. Choose which copy to keep. Identical files may still serve different purposes.";
                const rows=document.createElement("div");
                const message=document.createElement("p");message.className="muted-message";message.setAttribute("role","status");
                duplicates.append(title,info,message,rows);
                const getPage=pagedList(rows,eligibleGroups,group=>{
                    const block=document.createElement("div");block.className="decision-row";
                    const details=document.createElement("div");details.className="decision-info";
                    const heading=document.createElement("h3");heading.textContent="Duplicate "+group.kind.toLowerCase()+" — "+group.copies[0].name;
                    const caption=document.createElement("p");
                    caption.textContent=group.copies.length+" matching copies · "+formatSize(group.size)+" each · identical contents";
                    details.append(heading,caption);
                    const pickerLabel=document.createElement("label");pickerLabel.textContent="Keep this copy:";
                    const picker=document.createElement("select");picker.className="inventory-select";picker.setAttribute("aria-label","Choose copy to keep");
                    const placeholder=document.createElement("option");placeholder.value="";placeholder.textContent="Choose a copy to keep";picker.appendChild(placeholder);
                    const eligible=group.copies.filter(c=>c.cleanupId);
                    for(const copy of group.copies){
                        const location=document.createElement("p");location.textContent=copy.path+(copy.cleanupId?"":" (not available for removal)");details.appendChild(location);
                        if(copy.cleanupId){
                            const option=document.createElement("option");option.value=copy.cleanupId;option.textContent=copy.path;picker.appendChild(option);
                        }
                    }
                    const remove=document.createElement("button");remove.type="button";remove.className="cleanup-delete";
                    remove.textContent="Delete other copies…";remove.disabled=true;
                    picker.disabled=eligible.length<2;
                    picker.onchange=()=>{remove.disabled=cleanupUiBusy||eligible.length<2||!eligible.some(c=>c.cleanupId===picker.value);};
                    remove.onclick=async()=>{
                        if(cleanupUiBusy||!eligible.some(c=>c.cleanupId===picker.value))return;
                        const selected=eligible.filter(c=>c.cleanupId!==picker.value).map(c=>c.cleanupId);
                        if(!selected.length)return;
                        cleanupUiBusy=true;picker.disabled=true;remove.disabled=true;
                        const scan=document.getElementById("scanPC");const previous=scan.disabled;scan.disabled=true;
                        const currentPage=getPage();
                        let feedback="";
                        try{
                            message.textContent="Verifying duplicate contents…";
                            const out=await window.storageAPI.recycleSelected(selected);
                            if(out.cancelled){feedback="Deletion cancelled. Nothing was moved.";return;}
                            updateAfterCleanup(out);
                            feedback=out.moved.length+" duplicate copies moved to Recycle Bin.";
                            if(out.failed.length)feedback+=" Not moved: "+out.failed.map(f=>f.name+": "+f.message).join("; ");
                            if(out.moved.length)loadStorage().catch(console.error);
                        }catch(err){feedback="Cleanup not completed: "+(err.message||String(err));}
                        finally{
                            cleanupUiBusy=false;scan.disabled=previous;
                            showDuplicates(currentPage);show();
                            const status=duplicates.querySelector(".duplicate-status");
                            if(status)status.textContent=feedback;
                        }
                    };
                    pickerLabel.appendChild(picker);
                    details.append(pickerLabel,remove);block.appendChild(details);return block;
                },"No verified duplicate files or folders found in the scanned locations.",page);
                message.className="muted-message duplicate-status";
            }
            function show(page=0){
                renderSelectableList(list,summary.canClean,(categories.duplicateGroups||[]).length?"No other cleanup suggestions.":"No files can be confidently recommended for cleanup from this scan.",{
                    initialPage:page,onCleanup:(out,currentPage)=>{updateAfterCleanup(out);showDuplicates();show(currentPage);}
                });
            }
            showDuplicates();show();
        } else if(tab==="personal") {
            explanation.textContent="Downloads, documents and desktop files of at least 1 MB, last modified 30 days ago or earlier. Date modified does not prove the last time a file was used. Shortcuts and obvious credential filenames are excluded. Review before removing.";
            const filters=document.createElement("div"); filters.className="personal-filters";
            const search=document.createElement("input");search.type="search";
            search.placeholder="Search old files or folders";search.className="inventory-select";
            search.setAttribute("aria-label","Search old personal files");
            const age=document.createElement("select");age.className="inventory-select";
            age.setAttribute("aria-label","Last modified age");
            for(const [days,label] of [[30,"1 month or older"],[60,"2 months or older"],[180,"6 months or older"],[365,"1 year or older"],[730,"2 years or older"]]){
                const option=document.createElement("option");option.value=days;option.textContent=label;age.appendChild(option);
            }
            const source=document.createElement("select");source.className="inventory-select";
            source.setAttribute("aria-label","Location");
            for(const label of ["All locations","Downloads","Documents","Desktop"]){
                const option=document.createElement("option");option.value=label;option.textContent=label;source.appendChild(option);
            }
            const stats=document.createElement("p");stats.className="muted-message";
            function filter(page=0){
                if(cleanupUiBusy)return;
                const query=search.value.trim().toLowerCase();
                const items=(categories.oldPersonalFiles||[]).filter(item=>item.ageDays>=Number(age.value)
                    &&(source.value==="All locations"||item.root===source.value)
                    &&(!query||[item.name,item.path].some(v=>String(v||"").toLowerCase().includes(query))));
                stats.textContent=items.length+" old files or folders · "+formatSize(totalSize(items))+" to review, not automatically recoverable";
                renderSelectableList(list,items,"No old files or folders found for these filters.",{
                    initialPage:page,onCleanup:(out,currentPage)=>{updateAfterCleanup(out);filter(currentPage);}
                });
            }
            search.oninput=()=>filter();age.onchange=()=>filter();source.onchange=()=>filter();
            filters.append(search,age,source);content.append(explanation,filters,stats,list);filter();
        } else if(tab==="leftover") {
            explanation.textContent="Delete verified old leftovers or recognized optional download caches directly here. Active games, saves, unknown formats and shared graphics caches are kept.";
            const filters=document.createElement("div");filters.className="personal-filters";
            const search=document.createElement("input");search.type="search";search.className="inventory-select";search.placeholder="Search cache or game name";search.setAttribute("aria-label","Search leftover caches");
            const status=document.createElement("select");status.className="inventory-select";status.setAttribute("aria-label","Filter leftover status");
            for(const [value,label] of [["all","All detected caches"],["clean","Can delete"],["review","Needs review"],["keep","Keep"]]){
                const opt=document.createElement("option");opt.value=value;opt.textContent=label;status.appendChild(opt);
            }
            const stats=document.createElement("p");stats.className="muted-message";
            const message=document.createElement("p");message.className="muted-message";message.setAttribute("role","status");
            let getPage=()=>0;
            function filter(page=0){
                if(cleanupUiBusy)return;
                const query=search.value.trim().toLowerCase();
                const selectable=new Map((categories.leftovers||[]).filter(i=>i.cacheKind).map(i=>[i.path,findFileCandidate(i)]).filter(([,i])=>i));
                const all=(categories.leftovers||[]).filter(i=>i.cacheKind);
                const items=all.filter(i=>(status.value==="all"||
                    (status.value==="review"&&i.category!=="Protected"&&!selectable.has(i.path))||
                    (status.value==="keep"&&i.category==="Protected")||
                    (status.value==="clean"&&selectable.has(i.path)))&&
                    (!query||[i.name,i.possibleOwner,i.path].some(v=>String(v||"").toLowerCase().includes(query))))
                    .sort((a,b)=>Number(selectable.has(b.path))-Number(selectable.has(a.path)));
                stats.textContent=items.length+" found · "+formatSize(totalSize(items))+" measured · "+items.filter(i=>selectable.has(i.path)).length+" eligible to delete";
                getPage=pagedList(list,items,i=>renderFileAction(i,selectable.get(i.path),candidate=>
                    removeDetectedFile(candidate,{list,controls:[search,status],message,getPage,refresh:filter})),"No caches match these filters.",page);
            }
            search.oninput=()=>filter();status.onchange=()=>filter();filters.append(search,status);
            content.append(explanation,filters,stats,message,list);filter();
        } else if(tab==="uninstall") {
            explanation.textContent="Choose an app or game you no longer want. Usage history is only an observation, not proof an app is unused. Uninstallers may permanently remove local data or saves. No apps are selected automatically.";
            const filters=document.createElement("div");filters.className="personal-filters";
            const search=document.createElement("input");search.type="search";search.placeholder="Search apps or games";search.className="inventory-select";search.setAttribute("aria-label","Search uninstall apps");
            const activity=document.createElement("select");activity.className="inventory-select";activity.setAttribute("aria-label","Filter by observed activity");
            for(const [value,label] of [["all","All activity"],["older","Last observed 30+ days ago"],["unknown","Usage unknown"],["recent","Observed in last 30 days"]]){
                const option=document.createElement("option");option.value=value;option.textContent=label;activity.appendChild(option);
            }
            const kind=document.createElement("select");kind.className="inventory-select";kind.setAttribute("aria-label","Filter app type");
            for(const [value,label] of [["all","Apps & games"],["apps","Apps"],["games","Games"]]){
                const option=document.createElement("option");option.value=value;option.textContent=label;kind.appendChild(option);
            }
            const pending=document.createElement("div");
            const stats=document.createElement("p");stats.className="muted-message";
            const message=document.createElement("p");message.className="muted-message";
            let getPage=()=>0;
            function observed(item){
                const last=Date.parse(currentActivityData.history?.[item.id]?.lastSeen);
                const days=Math.floor((Date.now()-last)/86400000);
                if(!Number.isFinite(last)||days<0)return {key:"unknown",label:"Usage unknown"};
                return days>=30?{key:"older",label:"Last observed "+days+" days ago"}:
                    {key:"recent",label:days===0?"Observed today":"Last observed "+days+" days ago"};
            }
            function blocked(item){
                return item.uninstallBlocked||
                    (currentActivityData.protectedAppIds.has(item.id)?"You chose to keep this app":
                    currentActivityData.activeIds.has(item.id)?"Currently observed running":"");
            }
            async function action(fn){
                if(cleanupUiBusy)return;
                cleanupUiBusy=true;
                const scan=document.getElementById("scanPC");scan.disabled=true;
                for(const control of [search,activity,kind,...pending.querySelectorAll("button"),...list.querySelectorAll("button")])control.disabled=true;
                const page=getPage();
                message.textContent="Checking installation…";
                try{await fn();}catch(err){message.textContent=err.message||String(err);}
                finally{cleanupUiBusy=false;scan.disabled=false;search.disabled=activity.disabled=kind.disabled=false;show(page);}
            }
            function checkPanel(){
                pending.replaceChildren();
                for(const [id,request] of pendingUninstalls){
                    const item=request.item;
                    const box=document.createElement("div");box.className="cleanup-selection-bar";
                    const detail=document.createElement("p");detail.textContent=item.name+" — "+request.instructions+" (Optional status check)";
                    const check=document.createElement("button");check.type="button";check.className="secondary-btn";check.textContent="Check installed status";
                    check.onclick=()=>action(async()=>{
                        const out=await window.storageAPI.checkUninstall(item.id);
                        message.textContent=out.message;
                        uninstallNotes.set(item.id,out.message);
                        if(out.status==="removed"){
                            for(const key of ["games","apps"])categories[key]=(categories[key]||[]).filter(a=>a.id!==item.id);
                            summary.keep=summary.keep.filter(a=>a.id!==item.id);
                            pendingUninstalls.delete(id);
                            uninstallNotes.delete(id);
                            refreshMetrics();
                            loadStorage().catch(console.error);
                        }
                    });
                    const dismiss=document.createElement("button");dismiss.type="button";dismiss.className="secondary-btn";dismiss.textContent="Dismiss";
                    dismiss.onclick=()=>action(async()=>{
                        await window.storageAPI.dismissUninstall(item.id);
                        pendingUninstalls.delete(id);
                        uninstallNotes.delete(id);
                        message.textContent="Status dismissed. No uninstall is assumed.";
                    });
                    box.append(detail,check,dismiss);pending.appendChild(box);
                }
            }
            function show(page=0){
                if(cleanupUiBusy)return;
                checkPanel();
                const query=search.value.trim().toLowerCase();
                const entries=(kind.value==="all"?[...(categories.games||[]),...(categories.apps||[])]:categories[kind.value]||[])
                    .filter(item=>(activity.value==="all"||observed(item).key===activity.value)&&
                        (!query||[item.name,item.publisher].some(v=>String(v||"").toLowerCase().includes(query))))
                    .sort((a,b)=>Number(Boolean(blocked(a)))-Number(Boolean(blocked(b)))||
                        Number(observed(b).key==="older")-Number(observed(a).key==="older")||(b.size||0)-(a.size||0));
                stats.textContent=entries.length+" apps or games · "+entries.filter(item=>!blocked(item)).length+" available to review";
                getPage=pagedList(list,entries,item=>{
                    const reason=blocked(item);
                    const row=renderDecisionRow({...item,explanation:[observed(item).label,reason,uninstallNotes.get(item.id)].filter(Boolean).join(" · ")});
                    const btn=document.createElement("button");btn.type="button";btn.className="secondary-btn";btn.textContent=reason?"Keep":"Uninstall…";
                    btn.disabled=Boolean(reason);
                    btn.onclick=()=>action(async()=>{
                        const out=await window.storageAPI.requestUninstall(item.id);
                        if(out.cancelled){message.textContent="Uninstall cancelled.";return;}
                        pendingUninstalls.set(item.id,{item,instructions:out.instructions});
                        message.textContent="Uninstall request sent. You can continue using Storage Cleaner. Check installed status if you complete the uninstall.";
                        uninstallNotes.delete(item.id);
                    });
                    row.appendChild(btn);return row;
                },"No matching apps or games.",page);
            }
            search.oninput=()=>show();activity.onchange=()=>show();kind.onchange=()=>show();
            filters.append(search,activity,kind);
            content.append(explanation,filters,stats,message,pending,list);
            refreshUninstallView=()=>show(getPage());
            show();
        } else if(tab==="keep") {
            explanation.textContent="Important, installed, recently used, or not yet identified. We won't recommend removing these.";
            const search=document.createElement("input");
            search.type="search"; search.placeholder="Find an app, game or file";
            search.className="inventory-select"; search.setAttribute("aria-label","Search kept items");
            const filter=()=>{
                const value=search.value.trim().toLowerCase();
                const filtered=summary.keep.filter(item=>!value || [item.name,item.type,item.explanation].some(v=>String(v||"").toLowerCase().includes(value)));
                pagedList(list,filtered,renderDecisionRow,"No matching items to keep.");
            };
            search.oninput=filter;
            content.append(explanation,search,list); filter();
        } else {
            explanation.textContent="Explore all scanned items. Delete eligible detected files directly here; protected and unverified files remain visible with a reason.";
            const picker=document.createElement("select"); picker.className="inventory-select"; picker.setAttribute("aria-label","Storage category");
            const groups=[["games","Games",renderAppOrGameCard],["apps","Installed apps",renderAppOrGameCard],
                ["leftovers","Detected files",renderDecisionRow],["caches","Caches",renderCacheCard],
                ["systemComponents","System components",renderAppOrGameCard]];
            const message=document.createElement("p");message.className="muted-message";message.setAttribute("role","status");
            const options=new Map();
            for(const [key,label] of groups) {
                const option=document.createElement("option"); option.value=key;
                option.textContent=label+" ("+(categories[key]||[]).length+")"; picker.appendChild(option);options.set(key,option);
            }
            let getPage=()=>0;
            const show=(page=0)=>{
                if(cleanupUiBusy)return;
                for(const [key,label] of groups)options.get(key).textContent=label+" ("+(categories[key]||[]).length+")";
                const [key,,render]=groups.find(g=>g[0]===picker.value);
                let items=categories[key]||[];
                if(key==="leftovers"){
                    items=[...items].sort((a,b)=>Number(!!findFileCandidate(b))-Number(!!findFileCandidate(a)));
                    getPage=pagedList(list,items,i=>renderFileAction(i,findFileCandidate(i),candidate=>
                        removeDetectedFile(candidate,{list,controls:[picker],message,getPage,refresh:show})),
                        "No items found in this category.",page);
                }else getPage=pagedList(list,items,render,"No items found in this category.",page);
            };
            picker.onchange=()=>{message.textContent="";show();};
            content.append(explanation,picker,message,list); show();
        }
    }
    for(const [id,label] of tabs) {
        const btn=document.createElement("button"); btn.type="button"; btn.textContent=label;
        btn.setAttribute("role","tab"); btn.onclick=()=>openTab(id); buttons.set(id,btn); tabBar.appendChild(btn);
    }
    panel.append(heading,sub,metrics,tabBar,content);
    container.appendChild(panel); openTab("clean");

    const errorsEl=document.getElementById("scan-errors");
    errorsEl.replaceChildren();
    if(result.errors?.length) {
        errorsEl.style.display="block";
        const details=document.createElement("details");
        const label=document.createElement("summary");
        label.textContent=`${result.errors.length} scan notices · some locations could not be fully checked`;
        details.appendChild(label);
        for(const err of result.errors) {
            const p=document.createElement("p"); p.className="error-item";
            p.textContent=err.phase+": "+err.message;
            details.appendChild(p);
        }
        errorsEl.appendChild(details);
    } else errorsEl.style.display="none";
}

// ── Scan PC button ─────────────────────────────────────────────────────────────

document.getElementById("scanPC").addEventListener("click", async () => {
    const button     = document.getElementById("scanPC");
    const statusEl   = document.getElementById("scan-status");
    const progressEl = document.getElementById("scan-progress");
    const phaseLabel = document.getElementById("phase-label");
    const resultsEl  = document.getElementById("scan-results");
    const errorsEl   = document.getElementById("scan-errors");

    window.appShell?.scanStarted();
    button.disabled            = true;
    statusEl.style.display     = "block";
    resultsEl.style.display    = "none";
    errorsEl.style.display     = "none";
    progressEl.value           = 0;
    phaseLabel.textContent     = "Preparing…";

    document.getElementById("cleanup-report").style.display="none";
    const cleanupProgress = window.storageAPI.onScanProgress(handleProgress);

    try {
        const result = await window.storageAPI.scanPC();

        if (result && result.busy) {
            phaseLabel.textContent = "A scan is already in progress — please wait.";
            window.appShell?.scanFailed("Please wait for the current operation to finish.");
            return;
        }

        renderResults(result);
        window.appShell?.showPage("cleanup");
        loadStorage().catch(console.error);
    } catch (err) {
        window.appShell?.scanFailed("Try Scan PC again after checking the scan notice.");
        phaseLabel.textContent = `Scan failed: ${err.message}`;
        errorsEl.style.display = "block";
        errorsEl.textContent = `Scan failed: ${err.message}`;
    } finally {
        cleanupProgress();
        button.disabled        = false;
        statusEl.style.display = "none";
    }
});

// ── Activity Tracking Controls & Events ────────────────────────────────────────

async function initActivityControls() {
    const toggle = document.getElementById("trackingToggle");
    if (toggle) {
        toggle.addEventListener("change", async (e) => {
            const targetState = e.target.checked;
            try {
                if (window.storageAPI && window.storageAPI.setTrackingEnabled) {
                    await window.storageAPI.setTrackingEnabled(targetState);
                }
            } catch (err) {
                console.error("Failed to update tracking state:", err);
                toggle.checked = !targetState;
            }
        });
    }

    const clearBtn = document.getElementById("clearHistoryBtn");
    if (clearBtn) {
        clearBtn.addEventListener("click", async () => {
            const confirmed = window.confirm("Are you sure you want to clear all recorded activity history?");
            if (!confirmed) return;
            try {
                if (window.storageAPI && window.storageAPI.clearActivityHistory) {
                    await window.storageAPI.clearActivityHistory();
                }
            } catch (err) {
                console.error("Failed to clear activity history:", err);
            }
        });
    }

    try {
        if (window.storageAPI && window.storageAPI.getActivityData) {
            const data = await window.storageAPI.getActivityData();
            updateActivityState(data);
        }
    } catch (err) {
        console.error("Failed to get initial activity data:", err);
    }

    if (window.storageAPI && window.storageAPI.onActivityUpdated) {
        window.storageAPI.onActivityUpdated((data) => {
            updateActivityState(data);
            refreshAllCardsActivity();
        });
    }
}

// ── Initialise ─────────────────────────────────────────────────────────────────
loadStorage().catch(console.error);
initActivityControls().catch(console.error);
