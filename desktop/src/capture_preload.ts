import { contextBridge, ipcRenderer } from 'electron';
import type { CaptureNotice, CapturePanel } from './bridge';

// This window has no app bridge, navigation or connection to a home.
const panel: CapturePanel = {
  read: () => ipcRenderer.invoke('regular-staff:capture-read'),
  onChange: listener => { ipcRenderer.on('regular-staff:capture-change', (_event, view: CaptureNotice) => listener(view)); },
  ready: size => ipcRenderer.invoke('regular-staff:capture-ready', size),
  send: send => ipcRenderer.invoke('regular-staff:capture-send', send),
  answer: yes => ipcRenderer.invoke('regular-staff:capture-answer-notice', yes),
  keysAreFree: keys => ipcRenderer.invoke('regular-staff:capture-keys-free', keys),
  useKeys: keys => ipcRenderer.invoke('regular-staff:capture-keys-use', keys),
};
contextBridge.exposeInMainWorld('capturePanel', panel);
