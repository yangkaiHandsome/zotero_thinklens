/* global Services, ChromeUtils, Zotero */
/* eslint-disable @typescript-eslint/no-unused-vars */

var chromeHandle = null;
var addonBundleLoaded = false;

function registerChrome(rootURI) {
  try {
    const aomStartup = Components.classes[
      "@mozilla.org/addons/addon-manager-startup;1"
    ].getService(Components.interfaces.amIAddonManagerStartup);
    const manifestURI = Services.io.newURI(rootURI + "manifest.json");
    chromeHandle = aomStartup.registerChrome(manifestURI, [
      ["content", "thinklens", "content/"],
    ]);
  } catch (e) {
    Zotero.logError(e);
  }
}

function loadAddonBundle(rootURI) {
  if (addonBundleLoaded) return;
  const mainWin = typeof Zotero.getMainWindow === "function" ? Zotero.getMainWindow() : null;
  const sandbox = {
    Zotero,
    Services,
    Components,
    ChromeUtils,
    IOUtils,
    PathUtils,
    Localization,
    DOMParser,
    XMLSerializer,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Blob,
    File,
    crypto,
    atob,
    btoa,
    fetch,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  if (typeof AbortController === "function") {
    sandbox.AbortController = AbortController;
  } else if (mainWin && typeof mainWin.AbortController === "function") {
    sandbox.AbortController = mainWin.AbortController;
  }
  if (typeof XMLHttpRequest === "function") {
    sandbox.XMLHttpRequest = XMLHttpRequest;
  } else if (mainWin && typeof mainWin.XMLHttpRequest === "function") {
    sandbox.XMLHttpRequest = mainWin.XMLHttpRequest;
  }
  if (typeof navigator !== "undefined") {
    sandbox.navigator = navigator;
  }
  Services.scriptloader.loadSubScript(rootURI + "content/scripts/thinklens.js", sandbox);
  addonBundleLoaded = true;
}

function install() {}

async function startup({ id, version, rootURI }) {
  registerChrome(rootURI);
  loadAddonBundle(rootURI);
  if (Zotero.ThinkLens && Zotero.ThinkLens.hooks && Zotero.ThinkLens.hooks.onStartup) {
    await Zotero.ThinkLens.hooks.onStartup({ id, version, rootURI });
  }
}

function onMainWindowLoad({ window }) {
  if (Zotero.ThinkLens && Zotero.ThinkLens.hooks && Zotero.ThinkLens.hooks.onMainWindowLoad) {
    Zotero.ThinkLens.hooks.onMainWindowLoad(window);
  }
}

function onMainWindowUnload({ window }) {
  if (Zotero.ThinkLens && Zotero.ThinkLens.hooks && Zotero.ThinkLens.hooks.onMainWindowUnload) {
    Zotero.ThinkLens.hooks.onMainWindowUnload(window);
  }
}

async function shutdown() {
  if (Zotero.ThinkLens && Zotero.ThinkLens.hooks && Zotero.ThinkLens.hooks.onShutdown) {
    await Zotero.ThinkLens.hooks.onShutdown();
  }
  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
  if (Zotero.ThinkLens) {
    delete Zotero.ThinkLens;
  }
  addonBundleLoaded = false;
}

function uninstall() {}
