// The web build checks the server setup result types without the Node declarations.
import { desktopWords } from './words';
declare const process: { platform: string };

export const linuxDesktop = process.platform === 'linux';
export const words = desktopWords(linuxDesktop);
