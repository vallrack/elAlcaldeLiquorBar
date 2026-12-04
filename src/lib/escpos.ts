import {
  PrinterSettings,
  getPaperMetrics,
} from './printerSettings';

// ─── ESC/POS Byte Constants ───────────────────────────────────────────────────
const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const CMD_INIT = [ESC, 0x40]; // ESC @
const CMD_ALIGN_LEFT = [ESC, 0x61, 0x00];
const CMD_ALIGN_CENTER = [ESC, 0x61, 0x01];
const CMD_BOLD_ON = [ESC, 0x45, 0x01];
const CMD_BOLD_OFF = [ESC, 0x45, 0x00];
const CMD_SIZE_NORMAL = [GS, 0x21, 0x00];
const CMD_SIZE_DOUBLE_H = [GS, 0x21, 0x01];
const CMD_SIZE_DOUBLE_BOTH = [GS, 0x21, 0x11];
const CMD_CUT_PARTIAL = [GS, 0x56, 0x42, 0x03];
const CMD_DRAWER_KICK = [ESC, 0x70, 0x00, 0x19, 0xfa];

/**
 * Mapa CP437 / ASCII seguro para tildes y eñes en impresoras térmicas genéricas y de marca.
 */
const SPANISH_CHAR_MAP: Record<string, string> = {
  á: 'a',
  à: 'a',
  ä: 'a',
  é: 'e',
  è: 'e',
  ë: 'e',
  í: 'i',
  ì: 'i',
  ï: 'i',
  ó: 'o',
  ò: 'o',
  ö: 'o',
  ú: 'u',
  ù: 'u',
  ü: 'u',
  Á: 'A',
  É: 'E',
  Í: 'I',
  Ó: 'O',
  Ú: 'U',
  Ü: 'U',
  ñ: 'n',
  Ñ: 'N',
  '°': 'o',
  '¡': '!',
  '¿': '?',
  '×': 'x',
  '—': '-',
  '–': '-',
  '·': '.',
  '✓': 'OK',
};

function sanitizeEscPosText(input: string): string {
  return String(input ?? '')
    .split('')
    .map((ch) => SPANISH_CHAR_MAP[ch] ?? ch)
    .join('')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function encodeAscii(str: string): number[] {
  const clean = sanitizeEscPosText(str);
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    out.push(clean.charCodeAt(i) & 0x7f);
  }
  return out;
}

export class EscPosBuilder {
  private bytes: number[] = [];
  private readonly cols: number;

  constructor(cols: number) {
    this.cols = cols;
    this.bytes.push(...CMD_INIT);
  }

  raw(arr: number[]): this {
    this.bytes.push(...arr);
    return this;
  }

  align(mode: 'left' | 'center'): this {
    return this.raw(mode === 'center' ? CMD_ALIGN_CENTER : CMD_ALIGN_LEFT);
  }

  bold(on: boolean): this {
    return this.raw(on ? CMD_BOLD_ON : CMD_BOLD_OFF);
  }

  size(mode: 'normal' | 'tall' | 'big'): this {
    if (mode === 'big') return this.raw(CMD_SIZE_DOUBLE_BOTH);
    if (mode === 'tall') return this.raw(CMD_SIZE_DOUBLE_H);
    return this.raw(CMD_SIZE_NORMAL);
  }

  line(text = ''): this {
    this.bytes.push(...encodeAscii(text), LF);
    return this;
  }

  hr(ch = '-'): this {
    return this.line(ch.repeat(this.cols));
  }

  lr(left: string, right: string): this {
    const l = sanitizeEscPosText(left);
    const r = sanitizeEscPosText(right);
    const maxLeft = Math.max(4, this.cols - r.length - 1);
    const leftTrimmed = l.length > maxLeft ? l.slice(0, maxLeft) : l;
    const spaces = Math.max(1, this.cols - leftTrimmed.length - r.length);
    return this.line(leftTrimmed + ' '.repeat(spaces) + r);
  }

  wrappedItem(qty: number, name: string, priceStr: string): this {
    const prefix = `${qty}x ${sanitizeEscPosText(name)}`;
    const maxSingleLeft = this.cols - priceStr.length - 1;
    if (prefix.length <= maxSingleLeft) {
      return this.lr(prefix, priceStr);
    }
    this.line(prefix.slice(0, this.cols));
    return this.lr(`  ${prefix.slice(this.cols, this.cols * 2 - 2)}`, priceStr);
  }

  feed(lines = 3): this {
    for (let i = 0; i < lines; i++) this.bytes.push(LF);
    return this;
  }

  cut(): this {
    return this.raw(CMD_CUT_PARTIAL);
  }

  openDrawer(): this {
    return this.raw(CMD_DRAWER_KICK);
  }

  /**
   * Imprime un código QR nativo ESC/POS (GS ( k - Model 2) soportado por la gran mayoría
   * de impresoras térmicas modernas de 58mm y 80mm.
   */
  qrCode(content: string, moduleSize = 5): this {
    const clean = String(content ?? '').trim();
    if (!clean) return this;
    const dataBytes: number[] = [];
    for (let i = 0; i < clean.length; i++) {
      dataBytes.push(clean.charCodeAt(i) & 0x7f);
    }
    const storeLen = dataBytes.length + 3;
    const pL = storeLen & 0xff;
    const pH = (storeLen >> 8) & 0xff;
    const sizeByte = Math.min(8, Math.max(3, moduleSize));

    this.align('center');
    // 1. Seleccionar Model 2
    this.raw([GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]);
    // 2. Tamaño de módulo (3-8)
    this.raw([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, sizeByte]);
    // 3. Nivel de corrección de error M (49)
    this.raw([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31]);
    // 4. Guardar datos en el símbolo QR
    this.raw([GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30, ...dataBytes]);
    // 5. Imprimir símbolo QR
    this.raw([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]);
    this.bytes.push(LF);
    return this;
  }

  build(): Uint8Array {
    return new Uint8Array(this.bytes);
  }
}

export function createReceiptEscPosBuilder(settings: PrinterSettings): EscPosBuilder {
  const { columns } = getPaperMetrics(settings.paperWidth, settings.fontDensity);
  return new EscPosBuilder(columns);
}

// ─── Web Serial API (USB / COM directo) ───────────────────────────────────────
interface SerialPortLike {
  readable: unknown;
  writable: WritableStream<Uint8Array> | null;
  open: (opts: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
}

let activeSerialPort: SerialPortLike | null = null;

export function isSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export function isSerialConnected(): boolean {
  return Boolean(activeSerialPort && activeSerialPort.writable);
}

export async function connectSerialPrinter(baudRate = 9600): Promise<boolean> {
  if (!isSerialSupported()) {
    throw new Error('Tu navegador no soporta Web Serial API. Usa Chrome o Edge en PC.');
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const navSerial = (navigator as any).serial;
  const port = (await navSerial.requestPort()) as SerialPortLike;
  if (!port.writable) {
    await port.open({ baudRate });
  }
  activeSerialPort = port;
  return true;
}

export async function disconnectSerialPrinter(): Promise<void> {
  if (activeSerialPort) {
    try {
      await activeSerialPort.close();
    } catch {
      // noop
    }
    activeSerialPort = null;
  }
}

export async function writeSerialBytes(data: Uint8Array): Promise<void> {
  if (!activeSerialPort || !activeSerialPort.writable) {
    throw new Error('Impresora USB/Serial no conectada.');
  }
  const writer = activeSerialPort.writable.getWriter();
  try {
    await writer.write(data);
  } finally {
    writer.releaseLock();
  }
}

// ─── Web Bluetooth API (BLE térmico portátil 58mm / 80mm) ─────────────────────
const BLE_PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '0000ae30-0000-1000-8000-00805f9b34fb',
];

interface BleCharacteristicLike {
  properties: { write?: boolean; writeWithoutResponse?: boolean };
  writeValueWithResponse?: (val: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (val: BufferSource) => Promise<void>;
  writeValue?: (val: BufferSource) => Promise<void>;
}

let activeBleChar: BleCharacteristicLike | null = null;
let activeBleDeviceName: string | null = null;

export function isBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export function isBluetoothConnected(): boolean {
  return Boolean(activeBleChar);
}

export function getBluetoothDeviceName(): string | null {
  return activeBleDeviceName;
}

export async function connectBluetoothPrinter(): Promise<string> {
  if (!isBluetoothSupported()) {
    throw new Error('Tu navegador no soporta Web Bluetooth. Usa Chrome en Android/PC o el método RawBT.');
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const navBt = (navigator as any).bluetooth;
  const device = await navBt.requestDevice({
    acceptAllDevices: true,
    optionalServices: BLE_PRINTER_SERVICES,
  });
  const server = await device.gatt.connect();
  const services = await server.getPrimaryServices();

  let foundChar: BleCharacteristicLike | null = null;
  for (const svc of services) {
    const chars = await svc.getCharacteristics();
    for (const ch of chars) {
      if (ch.properties?.writeWithoutResponse || ch.properties?.write) {
        foundChar = ch;
        break;
      }
    }
    if (foundChar) break;
  }

  if (!foundChar) {
    throw new Error('No se encontró canal de impresión ESC/POS en este dispositivo Bluetooth.');
  }

  const devName: string = device.name || 'Impresora Bluetooth';
  activeBleChar = foundChar;
  activeBleDeviceName = devName;
  return devName;
}

export function disconnectBluetoothPrinter(): void {
  activeBleChar = null;
  activeBleDeviceName = null;
}

export async function writeBluetoothBytes(data: Uint8Array): Promise<void> {
  if (!activeBleChar) {
    throw new Error('Impresora Bluetooth no vinculada.');
  }
  const chunkSize = 100;
  for (let i = 0; i < data.length; i += chunkSize) {
    const slice = data.slice(i, i + chunkSize);
    if (activeBleChar.writeValueWithoutResponse && activeBleChar.properties.writeWithoutResponse) {
      await activeBleChar.writeValueWithoutResponse(slice);
    } else if (activeBleChar.writeValueWithResponse) {
      await activeBleChar.writeValueWithResponse(slice);
    } else if (activeBleChar.writeValue) {
      await activeBleChar.writeValue(slice);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

// ─── RawBT Intent para Android (Bluetooth / USB genéricas) ────────────────────
export function sendBytesViaRawBt(data: Uint8Array): boolean {
  if (typeof window === 'undefined') return false;
  let binary = '';
  for (let i = 0; i < data.length; i++) {
    binary += String.fromCharCode(data[i]);
  }
  const b64 = window.btoa(binary);
  const uri = `rawbt:base64,${b64}`;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nativeBridge = (window as any).AndroidPOSPrinter;
  if (nativeBridge && typeof nativeBridge.openExternalUri === 'function') {
    nativeBridge.openExternalUri(uri);
    return true;
  }

  const a = document.createElement('a');
  a.href = uri;
  a.click();
  return true;
}
