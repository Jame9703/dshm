/**
 * 手机自定义背景的本地存储与选图。
 * 仅使用应用沙箱与本地 preferences：不需要任何新权限、不登录、不同步。
 * 选图后重编码为 JPEG（丢弃 EXIF），旧图保留到新设置写入成功后再清理。
 */
import type { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { fileIo as fs, picker } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { image } from '@kit.ImageKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';

export interface WallpaperChoice {
  kind: string;
  path: string;
  blur: number;
  glass: number;
}

const STORE_NAME: string = 'dshm_mobile_wallpaper';
const KEY_KIND: string = 'kind';
const KEY_PATH: string = 'path';
const KEY_BLUR: string = 'blur';
const KEY_GLASS: string = 'glass';
const KIND_OFF: string = 'off';
const DIR_NAME: string = 'wallpaper';
const FILE_PREFIX: string = 'wp-';
const FILE_SUFFIX: string = '.jpg';
const MAX_INPUT_BYTES: number = 32 * 1024 * 1024;
const MAX_INPUT_PIXELS: number = 100000000;
const MAX_SIDE: number = 2560;
const JPEG_QUALITY: number = 82;
const MAX_OUTPUT_BYTES: number = 6 * 1024 * 1024;
const OWN_FILE_PATTERN: RegExp =
  /^wp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/i;

function isChoiceKind(kind: string): boolean {
  return kind === 'off' || kind === 'warm' || kind === 'ocean' || kind === 'dusk' || kind === 'photo';
}

function baseDir(context: common.Context): string {
  if (!context) {
    return '';
  }
  const raw: string = context.filesDir;
  if (typeof raw !== 'string' || raw.length === 0 || raw.charAt(0) !== '/') {
    return '';
  }
  let end: number = raw.length;
  while (end > 1 && raw.charAt(end - 1) === '/') {
    end--;
  }
  const base: string = raw.substring(0, end);
  return base === '/' ? '' : base;
}

function ensureDir(context: common.Context): string {
  const base: string = baseDir(context);
  if (base.length === 0) {
    return '';
  }
  const dir: string = base + '/' + DIR_NAME;
  try {
    if (!fs.accessSync(dir)) {
      try {
        fs.mkdirSync(dir, true);
      } catch (_err) {
        // 并发创建时目录可能已存在，下面统一用 lstat 校验。
      }
    }
    const stat: fs.Stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return '';
    }
    return dir;
  } catch (_err) {
    return '';
  }
}

function ownFileName(name: string): boolean {
  return name.length > 0 && OWN_FILE_PATTERN.test(name);
}

/** 只接受本应用壁纸子目录内、自建命名的普通文件，拒绝链接、目录与其它路径。 */
function isOwnedImage(context: common.Context, path: string): boolean {
  if (typeof path !== 'string' || path.length === 0) {
    return false;
  }
  const base: string = baseDir(context);
  if (base.length === 0) {
    return false;
  }
  const dir: string = base + '/' + DIR_NAME;
  const prefix: string = dir + '/';
  if (!path.startsWith(prefix)) {
    return false;
  }
  const name: string = path.substring(prefix.length);
  if (!ownFileName(name)) {
    return false;
  }
  try {
    const dirStat: fs.Stat = fs.lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return false;
    }
    const entry: fs.Stat = fs.lstatSync(path);
    if (entry.isSymbolicLink() || !entry.isFile()) {
      return false;
    }
    return entry.size > 0 && entry.size <= MAX_OUTPUT_BYTES;
  } catch (_err) {
    return false;
  }
}

function clampPercent(raw: preferences.ValueType): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return 0;
  }
  if (raw < 0) {
    return 0;
  }
  if (raw > 100) {
    return 100;
  }
  return raw;
}

function validChoice(choice: WallpaperChoice): boolean {
  if (!choice) {
    return false;
  }
  if (typeof choice.kind !== 'string' || typeof choice.path !== 'string') {
    return false;
  }
  if (!isChoiceKind(choice.kind)) {
    return false;
  }
  if (typeof choice.blur !== 'number' || typeof choice.glass !== 'number') {
    return false;
  }
  if (!Number.isFinite(choice.blur) || !Number.isFinite(choice.glass)) {
    return false;
  }
  return choice.blur >= 0 && choice.blur <= 100 && choice.glass >= 0 && choice.glass <= 100;
}

function isPickerCancel(err: BusinessError | undefined | null): boolean {
  if (err === undefined || err === null) {
    return false;
  }
  if (err.code === 13900020 || err.code === 0) {
    return true;
  }
  const message: string = err.message ?? '';
  return message.toLowerCase().indexOf('cancel') >= 0;
}

async function selectImageFile(context: common.Context): Promise<string[]> {
  const view = new picker.DocumentViewPicker(context);
  const opts = new picker.DocumentSelectOptions();
  opts.maxSelectNumber = 1;
  const extensions = '.jpg,.jpeg,.png,.webp,.heic,.heif';
  opts.fileSuffixFilters = [extensions];
  return view.select(opts).catch((err: BusinessError): string[] => {
    if (isPickerCancel(err)) { return []; }
    throw new Error('wallpaper file picker failed');
  });
}

async function selectPhoto(): Promise<string[]> {
  const view: photoAccessHelper.PhotoViewPicker = new photoAccessHelper.PhotoViewPicker();
  const options: photoAccessHelper.PhotoSelectOptions = {
    MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE,
    maxSelectNumber: 1
  };
  return await view.select(options)
    .then((result: photoAccessHelper.PhotoSelectResult): string[] => {
      const picked: string[] | undefined = result.photoUris;
      return picked === undefined ? [] : picked;
    })
    .catch((err: BusinessError): string[] => {
      if (isPickerCancel(err)) {
        return [];
      }
      throw new Error('wallpaper picker failed');
    });
}

/** 仅清理壁纸子目录中自建命名、非 keepPath 的普通图片；其它文件一律不碰。 */
function removeUnusedImages(context: common.Context, keepPath: string): void {
  const base: string = baseDir(context);
  if (base.length === 0) {
    return;
  }
  const dir: string = base + '/' + DIR_NAME;
  let names: string[] = [];
  try {
    const dirStat: fs.Stat = fs.lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return;
    }
    names = fs.listFileSync(dir);
  } catch (_err) {
    return;
  }
  for (const name of names) {
    if (!ownFileName(name)) {
      continue;
    }
    const full: string = dir + '/' + name;
    if (full === keepPath) {
      continue;
    }
    try {
      const entry: fs.Stat = fs.lstatSync(full);
      if (entry.isSymbolicLink() || !entry.isFile()) {
        continue;
      }
      fs.unlinkSync(full);
    } catch (_err) {
      // 清理失败不影响已经保存成功的新设置。
    }
  }
}

export class MobileWallpaperStore {
  async load(context: common.Context): Promise<WallpaperChoice> {
    if (baseDir(context).length === 0) {
      throw new Error('wallpaper storage unavailable');
    }
    let store: preferences.Preferences | undefined = undefined;
    try {
      store = await preferences.getPreferences(context, STORE_NAME);
    } catch (_err) {
      throw new Error('wallpaper preferences unavailable');
    }
    if (store === undefined) {
      throw new Error('wallpaper preferences unavailable');
    }
    let rawKind: preferences.ValueType = KIND_OFF;
    let rawPath: preferences.ValueType = '';
    let rawBlur: preferences.ValueType = 0;
    let rawGlass: preferences.ValueType = 0;
    try {
      rawKind = await store.get(KEY_KIND, KIND_OFF);
      rawPath = await store.get(KEY_PATH, '');
      rawBlur = await store.get(KEY_BLUR, 65);
      rawGlass = await store.get(KEY_GLASS, 62);
    } catch (_err) {
      throw new Error('wallpaper load failed');
    }
    const storedKind: string = typeof rawKind === 'string' ? rawKind : '';
    const kind: string = isChoiceKind(storedKind) ? storedKind : KIND_OFF;
    const blur: number = clampPercent(rawBlur);
    const glass: number = clampPercent(rawGlass);
    if (kind === 'photo') {
      const storedPath: string = typeof rawPath === 'string' ? rawPath : '';
      if (isOwnedImage(context, storedPath)) {
        return { kind: 'photo', path: storedPath, blur: blur, glass: glass };
      }
      return { kind: KIND_OFF, path: '', blur: blur, glass: glass };
    }
    return { kind: kind, path: '', blur: blur, glass: glass };
  }

  async pick(context: common.Context, fromFiles: boolean = false): Promise<string> {
    if (baseDir(context).length === 0) {
      throw new Error('wallpaper storage unavailable');
    }
    const uris: string[] = fromFiles ? await selectImageFile(context) : await selectPhoto();
    if (uris.length === 0) {
      return '';
    }
    if (uris.length !== 1) {
      throw new Error('wallpaper picker returned unexpected selection');
    }
    const uri: string = uris[0];
    if (typeof uri !== 'string' || uri.length === 0) {
      throw new Error('wallpaper picker returned empty uri');
    }
    const dir: string = ensureDir(context);
    if (dir.length === 0) {
      throw new Error('wallpaper storage unavailable');
    }
    let sourceFile: fs.File | undefined = undefined;
    let imageSource: image.ImageSource | undefined = undefined;
    let pixelMap: image.PixelMap | undefined = undefined;
    let packer: image.ImagePacker | undefined = undefined;
    let fd: number = -1;
    let tempPath: string = '';
    let finalPath: string = '';
    let renamed: boolean = false;
    let completed: boolean = false;
    try {
      sourceFile = fs.openSync(uri, fs.OpenMode.READ_ONLY);
      const sourceSize: number = fs.statSync(sourceFile.fd).size;
      if (!Number.isSafeInteger(sourceSize) || sourceSize <= 0 || sourceSize > MAX_INPUT_BYTES) {
        throw new Error('wallpaper source size rejected');
      }
      imageSource = image.createImageSource(sourceFile.fd);
      if (imageSource === undefined) {
        throw new Error('wallpaper decode unavailable');
      }
      const info: image.ImageInfo = await imageSource.getImageInfo();
      if (info.size.width <= 0 || info.size.height <= 0) {
        throw new Error('wallpaper image invalid');
      }
      if (info.size.width * info.size.height > MAX_INPUT_PIXELS) {
        throw new Error('wallpaper image too large');
      }
      const longest: number = Math.max(info.size.width, info.size.height);
      const scale: number = longest > MAX_SIDE ? MAX_SIDE / longest : 1;
      const desired: image.Size = {
        width: Math.max(1, Math.round(info.size.width * scale)),
        height: Math.max(1, Math.round(info.size.height * scale))
      };
      const decodeOptions: image.DecodingOptions = {
        desiredSize: desired,
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888
      };
      pixelMap = await imageSource.createPixelMap(decodeOptions);
      if (pixelMap === undefined) {
        throw new Error('wallpaper decode failed');
      }
      const actual: image.ImageInfo = await pixelMap.getImageInfo();
      if (actual.size.width <= 0 || actual.size.height <= 0 ||
        actual.size.width > MAX_SIDE || actual.size.height > MAX_SIDE) {
        throw new Error('wallpaper decoded size rejected');
      }
      packer = image.createImagePacker();
      if (packer === undefined) {
        throw new Error('wallpaper encoder unavailable');
      }
      const packOptions: image.PackingOption = {
        format: 'image/jpeg',
        quality: JPEG_QUALITY,
        bufferSize: MAX_OUTPUT_BYTES + 1,
        needsPackProperties: false
      };
      const encoded: ArrayBuffer = await packer.packToData(pixelMap, packOptions);
      if (!(encoded instanceof ArrayBuffer) || encoded.byteLength <= 0 || encoded.byteLength > MAX_OUTPUT_BYTES) {
        throw new Error('wallpaper encode rejected');
      }
      finalPath = dir + '/' + FILE_PREFIX + util.generateRandomUUID() + FILE_SUFFIX;
      tempPath = dir + '/tmp-' + util.generateRandomUUID() + '.part';
      const created: fs.File = fs.openSync(tempPath,
        fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | 0o200 | fs.OpenMode.NOFOLLOW);
      fd = created.fd;
      const written: number = fs.writeSync(fd, encoded);
      if (written !== encoded.byteLength) {
        throw new Error('wallpaper write incomplete');
      }
      fs.fsyncSync(fd);
      if (fs.statSync(fd).size !== encoded.byteLength) {
        throw new Error('wallpaper write size mismatch');
      }
      fs.closeSync(fd);
      fd = -1;
      fs.renameSync(tempPath, finalPath);
      tempPath = '';
      renamed = true;
      const entry: fs.Stat = fs.lstatSync(finalPath);
      if (entry.isSymbolicLink() || !entry.isFile() || entry.size !== encoded.byteLength) {
        throw new Error('wallpaper write verification failed');
      }
      completed = true;
      return finalPath;
    } catch (err) {
      throw err instanceof Error ? err : new Error('wallpaper pick failed');
    } finally {
      if (fd >= 0) {
        try {
          fs.closeSync(fd);
        } catch (_err) {
          // 描述符已关闭或失效。
        }
      }
      if (tempPath.length > 0) {
        try {
          fs.unlinkSync(tempPath);
        } catch (_err) {
          // 临时文件尚未创建或已清理。
        }
      }
      if (renamed && !completed && finalPath.length > 0) {
        try {
          fs.unlinkSync(finalPath);
        } catch (_err) {
          // 校验失败的新文件已清理。
        }
      }
      if (pixelMap !== undefined) {
        try {
          await pixelMap.release();
        } catch (_err) {
          // 已释放。
        }
      }
      if (packer !== undefined) {
        try {
          await packer.release();
        } catch (_err) {
          // 已释放。
        }
      }
      if (imageSource !== undefined) {
        try {
          await imageSource.release();
        } catch (_err) {
          // 已释放。
        }
      }
      if (sourceFile !== undefined) {
        try {
          fs.closeSync(sourceFile.fd);
        } catch (_err) {
          // 已关闭。
        }
      }
    }
  }

  async save(context: common.Context, choice: WallpaperChoice): Promise<boolean> {
    if (baseDir(context).length === 0 || !validChoice(choice)) {
      return false;
    }
    let storedPath: string = '';
    if (choice.kind === 'photo') {
      if (!isOwnedImage(context, choice.path)) {
        return false;
      }
      storedPath = choice.path;
    }
    let store: preferences.Preferences | undefined = undefined;
    try {
      store = await preferences.getPreferences(context, STORE_NAME);
    } catch (_err) {
      return false;
    }
    if (store === undefined) {
      return false;
    }
    try {
      await store.put(KEY_KIND, choice.kind);
      await store.put(KEY_PATH, storedPath);
      await store.put(KEY_BLUR, choice.blur);
      await store.put(KEY_GLASS, choice.glass);
      await store.flush();
    } catch (_err) {
      return false;
    }
    removeUnusedImages(context, storedPath);
    return true;
  }

  async discard(context: common.Context, path: string): Promise<void> {
    if (!isOwnedImage(context, path)) {
      return;
    }
    let applied: string = '';
    try {
      const store: preferences.Preferences = await preferences.getPreferences(context, STORE_NAME);
      const rawPath: preferences.ValueType = await store.get(KEY_PATH, '');
      applied = typeof rawPath === 'string' ? rawPath : '';
    } catch (_err) {
      // 无法确认当前已应用的壁纸时拒绝删除。
      return;
    }
    if (applied === path) {
      return;
    }
    try {
      const entry: fs.Stat = fs.lstatSync(path);
      if (entry.isSymbolicLink() || !entry.isFile()) {
        return;
      }
      fs.unlinkSync(path);
    } catch (_err) {
      // 已不存在或不可删除，保持无副作用。
    }
  }
}