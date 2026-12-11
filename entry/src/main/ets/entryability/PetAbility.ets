import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window, display } from '@kit.ArkUI';
import { BusinessError, commonEventManager } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { http } from '@kit.NetworkKit';
import fs from '@ohos.file.fs';
import { getNumber, getString } from 'connection';
import { PetWindowHolder } from '../pages/PetWindowHolder';

const DOMAIN: number = 0xD004;
const TAG: string = 'entry/pet';
const PET_MANAGER_EVENT: string = 'com.dshm.dshclient.pet.manager';
const PET_MANAGER_ACK_EVENT: string = 'com.dshm.dshclient.pet.manager.ack';

/**
 * dsh-pet 桌面宿主 Ability（PC/2in1）。
 *
 * 不绘制宠物：只创建宿主主窗 + 透明子窗，子窗加载 dsh-pet 自己的
 * runtime/electron-helper/probe.html（由宿主 /dsh-pet-native 路由提供）。
 *
 * 插件未安装 / 无 desktop 宠物时，页面会 404 / 无内容；本 Ability 只做窗口壳，
 * 不解析宠物配置。
 */
export default class PetAbility extends UIAbility {
  private hostWin: window.Window | undefined = undefined;
  private petSub: window.Window | undefined = undefined;
  private syncTimer: number = -1;
  private maskedW: number = -1;
  private maskedH: number = -1;
  private checkTimer: number = -1;
  private checkBusy: boolean = false;
  private petHttp: http.HttpRequest = http.createHttp();
  private managerEpoch: number = 0;
  private managerRevision: number = 0;
  private managerChildId: number = 0;
  private managerSubscriber: commonEventManager.CommonEventSubscriber | undefined = undefined;

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    const parameters: Record<string, Object> | undefined = want.parameters;
    const hostUrl: string | undefined = getString(parameters, 'dshPetHostUrl');
    const hostToken: string | undefined = getString(parameters, 'dshPetHostToken');
    this.managerEpoch = getNumber(parameters, 'dshPetManagerEpoch') ?? 0;
    this.managerRevision = getNumber(parameters, 'dshPetManagerRevision') ?? 0;
    this.managerChildId = getNumber(parameters, 'dshPetManagerChildId') ?? 0;
    if (hostUrl !== undefined) {
      AppStorage.setOrCreate<string>('dshLastHostUrl', hostUrl);
    }
    if (hostToken !== undefined) {
      AppStorage.setOrCreate<string>('dshLastHostToken', hostToken);
    }
    this.subscribePetManagerState();
    hilog.info(DOMAIN, TAG, 'PetAbility onCreate');
  }

  /** A same-bundle targeted event requests native Ability termination, never Web navigation. */
  private subscribePetManagerState(): void {
    try {
      const ownBundle: string = this.context.abilityInfo.bundleName;
      const subscriber: commonEventManager.CommonEventSubscriber = commonEventManager.createSubscriberSync({
        events: [PET_MANAGER_EVENT],
        publisherBundleName: ownBundle
      });
      this.managerSubscriber = subscriber;
      commonEventManager.subscribe(subscriber, (err: BusinessError, data: commonEventManager.CommonEventData): void => {
        if (err) {
          hilog.warn(DOMAIN, TAG, 'dsh-pet manager subscribe callback failed code=%{public}d', err.code);
          return;
        }
        if ((data.bundleName !== undefined && data.bundleName.length > 0 && data.bundleName !== ownBundle) ||
          data.event !== PET_MANAGER_EVENT) {
          hilog.warn(DOMAIN, TAG, 'dsh-pet manager event publisher scope mismatch');
          return;
        }
        const payload: string = data.data ?? '';
        const parts: string[] = payload.split(':');
        if (parts.length !== 3) {
          hilog.warn(DOMAIN, TAG, 'dsh-pet manager event payload invalid');
          return;
        }
        const epoch: number = Number(parts[0]);
        const revision: number = Number(parts[1]);
        const childId: number = Number(parts[2]);
        if (epoch !== this.managerEpoch || childId !== this.managerChildId ||
          !Number.isSafeInteger(revision) || revision <= this.managerRevision) {
          return;
        }
        hilog.info(DOMAIN, TAG, 'dsh-pet manager stop signal accepted');
        this.managerRevision = revision;
        this.context.terminateSelf().catch((terminateError: BusinessError): void => {
          hilog.warn(DOMAIN, TAG, 'dsh-pet manager terminate failed code=%{public}d', terminateError.code);
        });
      });
    } catch (_e) {
      hilog.warn(DOMAIN, TAG, 'dsh-pet manager event subscription unavailable');
      // The existing authenticated config check remains the fallback if CommonEvent is unavailable.
    }
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/PetHost', (err: BusinessError): void => {
      if (err.code !== 0) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}d', err.code);
        return;
      }
      windowStage.getMainWindow().then((win: window.Window): void => {
        this.waitAndSetup(windowStage, win);
      }).catch((e: BusinessError): void => {
        hilog.error(DOMAIN, TAG, 'getMainWindow failed: %{public}d', e.code);
      });
    });
  }

  /** dsh-pet 配置接口：认证通过同源 Cookie，token 不进入页面 URL。 */
  private configUrl(): string {
    const base: string = AppStorage.get<string>('dshLastHostUrl') ?? '';
    if (base.length === 0) {
      return '';
    }
    const origin: string = base.endsWith('/') ? base.substring(0, base.length - 1) : base;
    return origin + '/dsh-pet-7340/config';
  }

  /**
   * 本地 dsh-pet 配置文本（`$DSH_HOME/dsh-pet/main-config.jsonc`）。
   *
   * 【2026-11-27 为什么先读文件】0.2.3-alpha.2 把鉴权收紧成"Cookie，或仅在 `GET /`
   * 上用 `?token=` 换 Cookie"（`dsh-host-authentication-token` 的 `authorizeIndex`）。
   * 本 Ability 的 `petHttp` 不在 WebView 里、没有那份 Cookie，于是
   * `GET /dsh-pet-7340/config?token=…` 一律 404 ⇒ `hasDesktopPet` 永远为假 ⇒
   * PetAbility 起不来。改为直接读同沙箱里的配置文件，绕开鉴权。
   * 文件不存在时返回空串，调用方回退到原 HTTP 路径。
   */
  private localPetConfigText(): string {
    try {
      const home: string = this.context.filesDir + '/dsh/home';
      const paths: string[] = [
        home + '/dsh-pet/main-config.jsonc',
        home + '/dsh-pet/main-config.json',
      ];
      for (const path of paths) {
        try {
          const text: string = fs.readTextSync(path);
          if (text.length > 0) {
            return text;
          }
        } catch (e) {
          // 该候选不存在：继续下一个
        }
      }
    } catch (e) {
      // 拿不到 filesDir：交给 HTTP 回退
    }
    return '';
  }

  /** 是否存在 display=desktop|both 的宠物；优先本地配置，插件未装/接口 404 时返回 false。 */
  private async hasDesktopPet(): Promise<boolean> {
    if (this.checkBusy) {
      return true; // 上一次查询未回：按"仍在显示"处理，避免误杀
    }
    const local: string = this.localPetConfigText();
    if (local.length > 0) {
      return /"display"\s*:\s*"(desktop|both)"/.test(local);
    }
    const url: string = this.configUrl();
    if (url.length === 0) {
      return false;
    }
    this.checkBusy = true;
    try {
      const resp: http.HttpResponse = await this.petHttp.request(url, {
        method: http.RequestMethod.GET,
        connectTimeout: 3000,
        readTimeout: 3000,
        expectDataType: http.HttpDataType.STRING
      });
      const body: string = String(resp.result ?? '');
      return resp.responseCode === 200 && /"display"\s*:\s*"(desktop|both)"/.test(body);
    } catch (e) {
      return false;
    } finally {
      this.checkBusy = false;
    }
  }

  /** 静态路由是否可用（插件包已找到且 /dsh-pet-native 已注册）。 */
  private async hasNativePage(): Promise<boolean> {
    const page: string = this.buildUrl();
    if (page.length === 0) {
      return false;
    }
    try {
      const resp: http.HttpResponse = await this.petHttp.request(page, {
        method: http.RequestMethod.GET,
        connectTimeout: 3000,
        readTimeout: 3000,
        expectDataType: http.HttpDataType.STRING
      });
      return resp.responseCode === 200;
    } catch (e) {
      return false;
    }
  }

  /** 用宿主已发布的同源地址拼无凭据渲染页 URL。 */
  private buildUrl(): string {
    const base: string = AppStorage.get<string>('dshLastHostUrl') ?? '';
    if (base.length === 0) {
      return '';
    }
    const origin: string = base.endsWith('/') ? base.substring(0, base.length - 1) : base;
    const configUrl: string = origin + '/dsh-pet-7340/config';
    const d: display.Display = display.getDefaultDisplaySync();
    const scale: number = d.densityPixels > 0 ? d.densityPixels : 1;
    return origin + '/dsh-pet-native/probe.html?configUrl=' + encodeURIComponent(configUrl)
      + '&petIndex=0&scale=' + String(scale)
      + '&bridge=0&openTarget=web&isWindowClampedToWorkArea=1';
  }

  /** 宿主 URL/token 可能晚于窗口就绪发布：最多等 30s 再建窗，避免首启空跑。 */
  private async waitAndSetup(stage: window.WindowStage, host: window.Window): Promise<void> {
    const deadline: number = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (this.buildUrl().length > 0) {
        if (!await this.hasDesktopPet()) {
          hilog.info(DOMAIN, TAG, '无 desktop/both 宠物，PetAbility 退出');
          this.context.terminateSelf().catch((_e: BusinessError): void => {});
          return;
        }
        if (Date.now() >= deadline) {
          break;
        }
        const helperReady: boolean = await this.hasNativePage();
        if (Date.now() >= deadline) {
          break;
        }
        if (!helperReady) {
          // Host 启动时 Helper 路由稍晚注册；隐藏状态下继续短暂等待。
          await new Promise<void>((resolve: () => void): void => {
            setTimeout(resolve, 500);
          });
          continue;
        }
        await this.setup(stage, host, deadline);
        if (!PetWindowHolder.pageReady) {
          return;
        }
        this.startPetCheck();
        return;
      }
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 500);
      });
    }
    hilog.warn(DOMAIN, TAG, '等待宿主 URL 超时，PetAbility 退出');
    this.context.terminateSelf().catch((_e: BusinessError): void => {});
  }

  /** Keep both windows hidden until the WebView completes same-origin auth and loads the helper. */
  private async waitForPetPageReady(deadline: number): Promise<boolean> {
    while (Date.now() < deadline) {
      if (PetWindowHolder.pageReady) {
        return true;
      }
      if (PetWindowHolder.pageFailed) {
        return false;
      }
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 50);
      });
    }
    return false;
  }

  /** 运行期轮询：用户右键「不在桌面显示」后自动收起。 */
  private startPetCheck(): void {
    if (this.checkTimer >= 0) {
      return;
    }
    this.checkTimer = setInterval((): void => {
      this.hasDesktopPet().then((ok: boolean): void => {
        if (!ok) {
          hilog.info(DOMAIN, TAG, 'desktop 宠物已关闭，PetAbility 退出');
          this.context.terminateSelf().catch((_e: BusinessError): void => {});
        }
      }).catch((_e: Error): void => {});
    }, 2000);
  }

  private async setup(stage: window.WindowStage, host: window.Window, deadline: number): Promise<void> {
    const url: string = this.buildUrl();
    if (url.length === 0) {
      hilog.warn(DOMAIN, TAG, 'host url 未就绪，PetAbility 退出');
      this.context.terminateSelf().catch((_e: BusinessError): void => {});
      return;
    }
    const base: string = AppStorage.get<string>('dshLastHostUrl') ?? '';
    const origin: string = base.endsWith('/') ? base.substring(0, base.length - 1) : base;
    try {
      this.hostWin = host;
      const d: display.Display = display.getDefaultDisplaySync();
      const petSize: number = 620;
      const petX: number = Math.max(0, d.width - petSize - Math.round(d.width * 0.03));
      const petY: number = Math.max(0, d.height - petSize - Math.round(d.height * 0.12));

      // 宿主主窗只作「topmost 父窗 + 子窗跟随」用，不应被看见：
      // 用 forcible 限制把系统最小尺寸压到 40 步长，再缩成 70×70px 的小块，
      // 由 syncHostUnderPet 钉在宠物本体包围盒中心 → 被宠物不透明像素完全覆盖。
      try {
        await host.setWindowLimits({ minWidth: 40, minHeight: 40 }, true);
      } catch (e) {
        const err = e as BusinessError;
        hilog.warn(DOMAIN, TAG, 'setWindowLimits failed: %{public}d', err.code);
      }
      await host.resize(24, 24);
      host.setWindowDecorVisible(false);
      host.setWindowTitleButtonVisible(false, false, false);
      try {
        host.setWindowBackgroundColor('#00000000');
      } catch (e) {
        hilog.info(DOMAIN, TAG, 'host setWindowBackgroundColor skipped');
      }
      await host.setWindowTopmost(true);
      /*
       * 【Alt+Tab 修复，2026-11-23】桌宠窗口 Focusable=true + PetAbility 独立 mission
       * ⇒ 切换器里会出现一张没有画面的 PetAbility 卡片，切过去键盘事件还被桌宠 webview 吃掉。
       * 置顶与「不可获焦」必须成对：只置顶不关焦点就是报告里的故障态。
       */
      try {
        await host.setWindowFocusable(false);
      } catch (e) {
        const err = e as BusinessError;
        hilog.warn(DOMAIN, TAG, 'host setWindowFocusable(false) failed: %{public}d', err.code);
      }

      const options: window.SubWindowOptions = { title: 'DshPet', decorEnabled: false, outlineEnabled: false };
      const sub: window.Window = await stage.createSubWindowWithOptions('DshPet', options);
      this.petSub = sub;
      PetWindowHolder.sub = sub;
      await sub.resize(petSize, petSize);
      await sub.moveWindowTo(petX, petY);
      const token: string = AppStorage.get<string>('dshLastHostToken') ?? '';
      const bootstrapUrl: string = token.length > 0
        ? origin + '/?token=' + encodeURIComponent(token) : '';
      PetWindowHolder.pageReady = false;
      PetWindowHolder.pageFailed = false;
      PetWindowHolder.origin = origin;
      PetWindowHolder.bootstrapUrl = bootstrapUrl;
      PetWindowHolder.recovering = false;
      PetWindowHolder.helperRecoveryUsed = false;
      AppStorage.setOrCreate<string>('dshPetUrl', url);
      await sub.setUIContent('pages/PetWeb');
      try {
        sub.setWindowBackgroundColor('#00000000');
      } catch (e) {
        hilog.info(DOMAIN, TAG, 'setWindowBackgroundColor skipped');
      }
      try {
        await sub.setWindowFocusable(false);
      } catch (e) {
        const err = e as BusinessError;
        hilog.warn(DOMAIN, TAG, 'sub setWindowFocusable(false) failed: %{public}d', err.code);
      }
      await sub.setWindowTouchable(false).catch((e: BusinessError): void => {
        hilog.warn(DOMAIN, TAG, 'sub setWindowTouchable(false) failed: %{public}d', e.code);
      });
      await host.moveWindowTo(petX + Math.round((petSize - 24) / 2), petY + Math.round((petSize - 24) / 2));
      await host.showWindow();
      await sub.showWindow();
      hilog.info(DOMAIN, TAG, 'pet transparent subwindow shown while helper mounts');
      if (!await this.waitForPetPageReady(deadline)) {
        hilog.warn(DOMAIN, TAG, '桌宠隐藏页在启动期限内未就绪');
        this.context.terminateSelf().catch((_e: BusinessError): void => {});
        return;
      }
      hilog.info(DOMAIN, TAG, 'pet subwindow ready: %{public}s', url.split('?')[0]);
      this.syncHostUnderPet();
      this.syncTimer = setInterval((): void => {
        this.syncHostUnderPet();
        this.applyBorderMask();
      }, 100);
    } catch (e) {
      const err = e as BusinessError;
      hilog.error(DOMAIN, TAG, 'setup failed: %{public}d %{public}s', err.code, err.message);
    }
  }

  /**
   * 边框掩码：窗口外圈 4px alpha=0、其余 255。实测可使 WM 不再绘制窗口矩形阴影
   * （setWindowShadowEnabled 仅主窗可用，子窗报 1300004），且不裁剪任何内容；
   * 窗口尺寸变化时重挂。
   */
  private applyBorderMask(): void {
    const sub: window.Window | undefined = this.petSub;
    if (sub === undefined) {
      return;
    }
    try {
      const rect = sub.getWindowProperties().windowRect;
      const w: number = rect.width;
      const h: number = rect.height;
      if (w <= 0 || h <= 0 || (w === this.maskedW && h === this.maskedH)) {
        return;
      }
      const border: number = 4;
      const mask: Uint8Array = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        const inY: boolean = y >= border && y < h - border;
        const rowBase: number = y * w;
        for (let x = 0; x < w; x++) {
          if (inY && x >= border && x < w - border) {
            mask[rowBase + x] = 255;
          }
        }
      }
      sub.setWindowMaskWithAlpha(mask, w, h).then((): void => {
        this.maskedW = w;
        this.maskedH = h;
        hilog.info(DOMAIN, TAG, 'border mask applied %{public}d x %{public}d', w, h);
      }).catch((e: BusinessError): void => {
        hilog.warn(DOMAIN, TAG, 'border mask failed: %{public}d', e.code);
      });
    } catch (e) {
      // 未就绪
    }
  }

  private syncHostUnderPet(): void {
    const host: window.Window | undefined = this.hostWin;
    const sub: window.Window | undefined = this.petSub;
    if (host === undefined || sub === undefined) {
      return;
    }
    try {
      const sr = sub.getWindowProperties().windowRect;
      const hr = host.getWindowProperties().windowRect;
      let cx: number = sr.left + sr.width / 2;
      let cy: number = sr.top + sr.height / 2;
      if (PetWindowHolder.boxSize > 0 && PetWindowHolder.boxX >= 0) {
        // 宠物本体包围盒中心（物理像素）：宿主整窗藏到宠物身体下面
        cx = PetWindowHolder.boxX + PetWindowHolder.boxSize / 2;
        cy = PetWindowHolder.boxY + PetWindowHolder.boxSize * 0.5;
      }
      const x: number = Math.round(cx - hr.width / 2);
      const y: number = Math.round(cy - hr.height / 2);
      if (Math.abs(x - hr.left) > 2 || Math.abs(y - hr.top) > 2) {
        host.moveWindowTo(x, y).catch((e: BusinessError): void => {
          hilog.info(DOMAIN, TAG, 'host move rejected: %{public}d', e.code);
        });
      }
    } catch (e) {
      // 窗口未就绪：忽略
    }
  }

  onWindowStageDestroy(): void {
    if (this.checkTimer >= 0) {
      clearInterval(this.checkTimer);
      this.checkTimer = -1;
    }
    if (this.syncTimer >= 0) {
      clearInterval(this.syncTimer);
      this.syncTimer = -1;
    }
    this.hostWin = undefined;
    this.petSub = undefined;
    PetWindowHolder.sub = undefined;
    PetWindowHolder.pageReady = false;
    PetWindowHolder.pageFailed = false;
    PetWindowHolder.origin = '';
    PetWindowHolder.bootstrapUrl = '';
    PetWindowHolder.recovering = false;
    PetWindowHolder.helperRecoveryUsed = false;
  }

  onForeground(): void {
  }

  onBackground(): void {
  }

  onDestroy(): void {
    if (this.managerEpoch > 0 && this.managerChildId > 0) {
      const ownBundle: string = this.context.abilityInfo.bundleName;
      commonEventManager.publish(PET_MANAGER_ACK_EVENT, {
        bundleName: ownBundle,
        data: String(this.managerEpoch) + ':' + String(this.managerRevision) + ':' + String(this.managerChildId)
      }, (err: BusinessError): void => {
        if (err) { hilog.warn(DOMAIN, TAG, 'dsh-pet manager ack publish failed code=%{public}d', err.code); }
      });
    }
    const subscriber: commonEventManager.CommonEventSubscriber | undefined = this.managerSubscriber;
    this.managerSubscriber = undefined;
    if (subscriber !== undefined) {
      commonEventManager.unsubscribe(subscriber, (_err: BusinessError): void => {});
    }
  }
}
