import { app, BrowserWindow } from "electron";
import path from "node:path";
import { startServer } from "./server";

let mainWindow: BrowserWindow | null = null;
let serverPort: number | null = null;

function createWindow(port: number): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    title: "WarmPath",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);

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

      serverPort = await startServer(clientDistDir, 0);
      createWindow(serverPort);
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

  app.on("activate", () => {
    if (mainWindow === null && serverPort !== null) {
      createWindow(serverPort);
    }
  });
}
