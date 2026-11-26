/** Shared storage-focused rules for personal-file discovery and removal validation. */
"use strict";

const MIN_PERSONAL_BYTES = 1024 * 1024;
const PERSONAL_AGE_DAYS = Object.freeze([30,60,180,365,730]);
const MIN_PERSONAL_AGE_DAYS = PERSONAL_AGE_DAYS[0];
const EXCLUDED_NAMES = new Set(["node_modules", ".git", ".svn", ".hg", ".vs", "$recycle.bin", "system volume information"]);
const SHORTCUT_OR_CREDENTIAL_EXTENSION = /\.(?:lnk|url|website|appref-ms|pif|scf|rdp|kdbx|key|pem|pfx|p12)$/i;

// These are conservative filename hints, not inspection of personal file contents.
function isPersonalExcludedName(name) {
    if (typeof name !== "string" || !name) return true;
    if (name.startsWith(".") || EXCLUDED_NAMES.has(name.toLowerCase()) || SHORTCUT_OR_CREDENTIAL_EXTENSION.test(name)) return true;
    const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
    return /(?:^|[^a-z0-9])(?:passwords?|passwds?|credentials?|secrets?|api[ _.-]*keys?|access[ _.-]*tokens?|refresh[ _.-]*tokens?|private[ _.-]*keys?|recovery[ _.-]*codes?)(?:[^a-z0-9]|$)/.test(words);
}

module.exports = { MIN_PERSONAL_BYTES, PERSONAL_AGE_DAYS, MIN_PERSONAL_AGE_DAYS, isPersonalExcludedName };
