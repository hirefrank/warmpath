import { app, BrowserWindow, shell } from "electron";
import path from "node:path";
import { ServerHandle, startServer } from "./server";

let mainWindow: BrowserWindow | null = null;
let serverHandle: ServerHandle | null = null;

/** Opens external links in the user's default browser, never in Electron. */
function openExternal(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    void shell.openExternal(parsed.toString());
  }
}

function createWindow(port: number): void {
  const localOrigin = `http://127.0.0.1:${port}`;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    title: "WarmPath",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Keep the window on the local app; hand external links (job postings,
  // outreach URLs, etc.) to the OS browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url === localOrigin || url.startsWith(`${localOrigin}/`)) {
      return;
    }
    event.preventDefault();
    openExternal(url);
  });

  mainWindow.loadURL(localOrigin);

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app
    .whenReady()
    .then(async () => {
      // Store the database in the OS-appropriate user data directory.
      const dbPath = path.join(app.getPath("userData"), "warmpath.db");
      process.env.WARMPATH_DB_PATH = dbPath;

      // Determine where the pre-built React client lives.
      const clientDistDir = app.isPackaged
        ? path.join(process.resourcesPath, "client")
        : path.resolve(__dirname, "../../client/dist");

      serverHandle = await startServer(clientDistDir, 0);
      createWindow(serverHandle.port);
    })
    .catch((err) => {
      console.error("Failed to start WarmPath:", err);
      app.quit();
    });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  // Close the HTTP listener and the database connection cleanly so WAL
  // files are checkpointed and nothing is left holding locks.
  app.on("will-quit", () => {
    serverHandle?.close();
    serverHandle = null;
  });

  app.on("activate", () => {
    if (mainWindow === null && serverHandle !== null) {
      createWindow(serverHandle.port);
    }
  });
}
