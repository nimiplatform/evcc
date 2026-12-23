import { contextBridge, ipcRenderer } from 'electron';
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs';

installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });

contextBridge.exposeInMainWorld('evccNimiHost', {
  getConnection: () => ipcRenderer.invoke('evcc:get-connection'),
  getReconnectHint: () => ipcRenderer.invoke('evcc:get-reconnect-hint'),
  getHardwareSafetyState: () => ipcRenderer.invoke('evcc:get-hardware-safety-state'),
  setHardwareControlUnlocked: (unlocked: boolean) =>
    ipcRenderer.invoke('evcc:set-hardware-control-unlocked', { unlocked }),
  testConnection: (input: { serverUrl: string; authMode?: 'none' | 'api-key' | 'cookie'; secret?: string }) =>
    ipcRenderer.invoke('evcc:test-connection', input),
  loginAdminAndSave: (input: { serverUrl: string; password: string; label?: string }) =>
    ipcRenderer.invoke('evcc:login-admin-and-save', input),
  saveConnection: (input: {
    serverUrl: string;
    authMode?: 'none' | 'api-key' | 'cookie';
    secret?: string;
    label?: string;
  }) => ipcRenderer.invoke('evcc:save-connection', input),
  disconnect: () => ipcRenderer.invoke('evcc:disconnect'),
});
