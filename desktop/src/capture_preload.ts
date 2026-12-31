import { contextBridge, ipcRenderer } from 'electron';
import type { CaptureNotice, CapturePanel } from './bridge';

// This window has no app bridge, navigation or connection to a home.
const panel: CapturePanel = {
  read: () => ipcRenderer.invoke('panels:capture-read'),
  onChange: listener => { ipcRenderer.on('panels:capture-change', (_event, view: CaptureNotice) => listener(view)); },
  ready: size => ipcRenderer.invoke('panels:capture-ready', size),
  send: send => ipcRenderer.invoke('panels:capture-send', send),
  answer: yes => ipcRenderer.invoke('panels:capture-answer-notice', yes),
  keysAreFree: keys => ipcRenderer.invoke('panels:capture-keys-free', keys),
  useKeys: keys => ipcRenderer.invoke('panels:capture-keys-use', keys),
};
contextBridge.exposeInMainWorld('capturePanel', panel);
