import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { MobileSheetActions } from './MobileSheetActions';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import { MobileWallpaperStore } from './MobileWallpaperStore';
import type { WallpaperChoice } from './MobileWallpaperStore';

export function wallpaperSource(kind: string, path: string): ResourceStr {
  if (kind === 'photo' && path) { return 'file://' + path; }
  if (kind === 'ocean') { return $r('app.media.mobile_wall_ocean'); }
  if (kind === 'dusk') { return $r('app.media.mobile_wall_dusk'); }
  return $r('app.media.mobile_wall_warm');
}

export function wallpaperFill(dark: boolean): string {
  return dark ? '#29FFFFFF' : '#8AFFFFFF';
}

export function wallpaperEdge(dark: boolean): string {
  return dark ? '#52FFFFFF' : '#CAFFFFFF';
}

@Component
export struct MobileWallpaper {
  @Prop kind: string = 'off';
  @Prop path: string = '';
  @Prop dark: boolean = false;
  @Prop strength: number = 0;
  @Prop sample: boolean = false;

  build() {
    Stack() {
      if (this.kind !== 'off') {
        Image(wallpaperSource(this.kind, this.path))
          .width('100%').height('100%').objectFit(ImageFit.Cover)
          .autoResize(true).draggable(false).interpolation(ImageInterpolation.Medium)
          .blur(this.strength * (this.sample ? 0.22 : 0.62))
          .scale({ x: 1.07, y: 1.07 })
        Row().width('100%').height('100%')
          .backgroundColor(this.dark ? (this.kind === 'photo' ? '#9B08080F' : '#800E0910') :
            (this.kind === 'photo' ? '#B3FFFFFF' : '#A6FFFFFF'))
      }
    }
    .width('100%').height('100%').clip(true)
    .backgroundColor(this.dark ? '#101014' : '#F6F7FA')
    .accessibilityLevel('no-hide-descendants')
    .hitTestBehavior(HitTestMode.None)
  }
}

/** 不在滑块拖动时刷新整个导航栈。预览与正式页面共用背景和玻璃参数。 */
@Component
export struct MobileWallpaperPanel {
  @Prop initial: WallpaperChoice;
  @Prop dark: boolean = false;
  store: MobileWallpaperStore = new MobileWallpaperStore();
  applyChoice: (choice: WallpaperChoice) => void = (_choice: WallpaperChoice): void => {};
  cancel: () => void = (): void => {};
  @State private kind: string = 'off';
  @State private pickedFrom: string = '';
  @State private path: string = '';
  @State private blurValue: number = 0;
  @State private glass: number = 0;
  @State private busy: boolean = false;
  private saving: boolean = false;
  private mounted: boolean = false;
  private temporary: string = '';

  aboutToAppear(): void {
    this.mounted = true;
    this.kind = this.initial.kind;
    this.path = this.initial.path;
    this.blurValue = this.initial.blur;
    this.glass = this.initial.glass;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    if (!this.saving) { this.clean(); }
  }

  private clean(): void {
    const path = this.temporary;
    this.temporary = '';
    if (path) { this.store.discard(getContext(this), path).catch((_err: Object): void => {}); }
  }

  private name(kind: string): Resource {
    if (kind === 'warm') { return $r('app.string.mobile_wall_warm'); }
    if (kind === 'ocean') { return $r('app.string.mobile_wall_ocean'); }
    if (kind === 'dusk') { return $r('app.string.mobile_wall_dusk'); }
    if (kind === 'file') { return $r('app.string.mobile_wall_file'); }
    if (kind === 'photo') { return $r('app.string.mobile_wall_photo'); }
    return $r('app.string.mobile_wall_off');
  }

  private async choose(kind: string): Promise<void> {
    if (this.busy || !this.mounted) { return; }
    if (kind !== 'photo' && kind !== 'file') { this.kind = kind; return; }
    const context = getContext(this);
    this.busy = true;
    try {
      const path = await this.store.pick(context, kind === 'file');
      if (!path) { return; }
      if (!this.mounted) { await this.store.discard(context, path); return; }
      this.clean();
      this.temporary = path;
      this.path = path;
      this.pickedFrom = kind;
      this.kind = 'photo';
    } catch (_err) {
      if (this.mounted) { this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_wall_pick_error') }); }
    } finally { if (this.mounted) { this.busy = false; } }
  }

  private async save(): Promise<void> {
    if (this.busy || !this.mounted) { return; }
    const context = getContext(this);
    const choice: WallpaperChoice = {
      kind: this.kind, path: this.kind === 'photo' ? this.path : '',
      blur: this.blurValue, glass: this.glass
    };
    this.busy = true;
    this.saving = true;
    let success: boolean = false;
    try {
      success = await this.store.save(context, choice);
    } catch (_err) { success = false; }
    this.saving = false;
    if (success) {
      if (this.temporary === choice.path) { this.temporary = ''; }
      this.clean();
      this.applyChoice(choice);
    } else if (this.mounted) {
      this.busy = false;
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_wall_save_error') });
    } else {
      this.clean();
    }
  }

  @Builder
  Sample() {
    Stack() {
      MobileWallpaper({ kind: this.kind, path: this.path, dark: this.dark, strength: this.blurValue, sample: true })
      Row({ space: 10 }) {
        SymbolGlyph($r('sys.symbol.message_fill')).fontSize(18).fontColor([Light.TEXT])
        Text($r('app.string.mobile_wall_sample')).fontColor(Light.TEXT).fontSize(15).fontWeight(500)
      }.padding({ left: 20, right: 20 }).height(52).borderRadius(26)
      .backgroundColor(this.kind === 'off' ? Light.SURFACE_ALT : wallpaperFill(this.dark))
      .backdropBlur(this.kind === 'off' ? 0 : this.glass * 0.42)
      .border({ width: 0.65, color: wallpaperEdge(this.dark) })
    }.width('100%').height(144).clip(true).borderRadius(24)
  }

  private selected(kind: string): boolean {
    return this.kind === 'photo' ? this.pickedFrom === kind : this.kind === kind;
  }

  @Builder
  Swatch(kind: string) {
    Column({ space: 5 }) {
      Stack() {
        if (kind === 'off') {
          SymbolGlyph($r('sys.symbol.arrow_counterclockwise')).fontSize(21).fontColor([Light.TEXT_SECONDARY])
        } else if (kind === 'file') {
          SymbolGlyph($r('sys.symbol.folder')).fontSize(21).fontColor([Light.TEXT])
        } else if (kind === 'photo') {
          SymbolGlyph($r('sys.symbol.picture')).fontSize(22).fontColor([Light.TEXT])
        } else {
          Image(wallpaperSource(kind, '')).width('100%').height('100%').objectFit(ImageFit.Cover)
        }
      }.width('100%').height(50).clip(true).borderRadius(15).backgroundColor(Light.SURFACE_ALT)
      .border({ width: this.selected(kind) ? 2 : 0.6, color: this.selected(kind) ? Light.ACCENT : Light.CARD_BORDER })
      Text(this.name(kind)).fontSize(12).fontColor(this.selected(kind) ? Light.ACCENT : Light.TEXT_SECONDARY)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.layoutWeight(1).accessibilityGroup(true).accessibilitySelected(this.selected(kind))
    .onClick((): void => { this.choose(kind); })
  }

  @Builder
  Adjust(background: boolean) {
    Column() {
      Row() {
        Text(background ? $r('app.string.mobile_wall_background') : $r('app.string.mobile_wall_content'))
          .fontSize(14).fontWeight(500).fontColor(Light.TEXT).layoutWeight(1)
        Text(String(background ? this.blurValue : this.glass) + '%').fontSize(13).fontColor(Light.TEXT_SECONDARY)
      }.width('100%')
      Slider({ min: 0, max: 100, step: 1, value: background ? this.blurValue : this.glass })
        .id(background ? 'mobile-background-blur' : 'mobile-content-blur')
        .width('100%').height(38).selectedColor(Light.ACCENT)
        .accessibilityText(background ? $r('app.string.mobile_wall_background') : $r('app.string.mobile_wall_content'))
        .onChange((value: number): void => {
          if (background) { this.blurValue = Math.round(value); } else { this.glass = Math.round(value); }
        })
    }.width('100%').opacity(this.kind === 'off' ? 0.5 : 1).enabled(this.kind !== 'off')
  }

  build() {
    Column({ space: 10 }) {
      Scroll() {
        Column({ space: 14 }) {
          this.Sample()
          Row({ space: 8 }) {
            this.Swatch('off')
            this.Swatch('warm')
            this.Swatch('ocean')
            this.Swatch('dusk')
            this.Swatch('photo')
            this.Swatch('file')
          }.width('100%')
          this.Adjust(true)
          this.Adjust(false)
        }.width('100%').padding({ left: 4, right: 4, bottom: 6 })
      }.layoutWeight(1).width('100%').align(Alignment.TopStart).scrollBar(BarState.Auto)
      MobileSheetActions({ actionHeight: 48 }) {
        Row({ space: 10 }) {
          Button($r('app.string.mobile_wall_cancel')).height(48).layoutWeight(1).fontSize(15)
            .fontColor(neutralText()).backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .onClick((): void => { if (!this.busy) { this.cancel(); } })
          Button() {
            if (this.busy) { LoadingProgress().width(22).height(22).color(Color.White) }
            else { Text($r('app.string.mobile_wall_apply')).fontSize(16).fontWeight(600).fontColor(Color.White) }
          }.height(48).layoutWeight(1)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .onClick((): void => { this.save(); })
        }.width('100%')
      }
    }.width('100%').layoutWeight(1).padding({ left: 12, right: 12, bottom: 12 }).enabled(!this.busy)
  }
}
