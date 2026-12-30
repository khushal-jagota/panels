import { contextBridge, ipcRenderer } from 'electron';
import type { CapturePanel } from './bridge';

// This window has no app bridge, navigation or connection to a home.
const panel: CapturePanel = {
  read: () => ipcRenderer.invoke('panels:capture-read'),
  send: send => ipcRenderer.invoke('panels:capture-send', send),
};
contextBridge.exposeInMainWorld('capturePanel', panel);
