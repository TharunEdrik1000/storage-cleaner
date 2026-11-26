/**
 * preload.js
 * Bridges the main process and renderer via contextBridge.
 * Exposes a minimal, safe API surface under window.storageAPI.
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("storageAPI", {
    /** Fetch filesystem size information for all drives. */
    getStorage: () => ipcRenderer.invoke("get-storage"),
    getCleanupHistory: () => ipcRenderer.invoke("get-cleanup-history"),
    clearCleanupHistory: () => ipcRenderer.invoke("clear-cleanup-history"),
    onCleanupHistoryUpdated: callback => {
        const handler=(_event,data)=>callback(data);
        ipcRenderer.on("cleanup-history-updated",handler);
        return ()=>ipcRenderer.removeListener("cleanup-history-updated",handler);
    },

    /** Trigger a full PC scan and return the final categorised result. */
    scanPC: () => ipcRenderer.invoke("scan-pc"),

    recycleSelected: ids => ipcRenderer.invoke("recycle-selected", ids),
    analyzeStorage: scope => ipcRenderer.invoke("deep-storage-scan",scope),
    cancelStorageAnalysis: () => ipcRenderer.invoke("deep-storage-cancel"),
    getStorageView: (id,filters) => ipcRenderer.invoke("deep-storage-view",id,filters),
    deleteLargeFile: id => ipcRenderer.invoke("deep-storage-delete",id),
    onStorageAnalysisProgress: callback => {
        const handler=(_event,data)=>callback(data);
        ipcRenderer.on("deep-storage-progress",handler);
        return ()=>ipcRenderer.removeListener("deep-storage-progress",handler);
    },
    onStorageAnalysisStale: callback => {
        const handler=()=>callback();
        ipcRenderer.on("deep-storage-stale",handler);
        return ()=>ipcRenderer.removeListener("deep-storage-stale",handler);
    },
    requestUninstall: id => ipcRenderer.invoke("request-uninstall", id),
    checkUninstall: id => ipcRenderer.invoke("check-uninstall", id),
    dismissUninstall: id => ipcRenderer.invoke("dismiss-uninstall", id),

    /** Measure the deep byte size of a folder path on demand. */
    measureFolder: (folderPath) => ipcRenderer.invoke("measure-folder", folderPath),

    /** Fetch stored activity history, protected apps and tracking setting. */
    getActivityData: () => ipcRenderer.invoke("get-activity-data"),

    /** Enable or disable local activity tracking (opt-in). */
    setTrackingEnabled: (enabled) => ipcRenderer.invoke("set-tracking-enabled", enabled),

    /** Toggle protected status for an application. */
    toggleProtectApp: (appId) => ipcRenderer.invoke("toggle-protect-app", appId),

    /** Clear all recorded activity history. */
    clearActivityHistory: () => ipcRenderer.invoke("clear-activity-history"),

    /**
     * Register a callback for live activity updates from background polls.
     *
     * @param {function} callback
     * @returns {function} cleanup
     */
    onActivityUpdated: (callback) => {
        const handler = (_event, data) => callback(data);
        ipcRenderer.on("activity-updated", handler);
        return () => ipcRenderer.removeListener("activity-updated", handler);
    },

    /**
     * Register a progress callback for the ongoing scan.
     * The callback receives { event: string, payload: object }.
     * Returns a cleanup function — call it once the scan completes.
     *
     * @param {function} callback
     * @returns {function} cleanup
     */
    onScanProgress: (callback) => {
        const handler = (_event, data) => callback(data);
        ipcRenderer.on("scan-progress", handler);
        return () => ipcRenderer.removeListener("scan-progress", handler);
    }
});
