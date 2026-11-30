import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('beaconDesktop', {
  isDesktop: true,
  platform: process.platform,
});
