import { getArray, getRecord, getString } from 'connection';
import { desktopLocalizedText } from './DesktopHostActions';
import { DesktopPluginArtwork, desktopPluginIcon } from './DesktopPluginArtwork';
import { desktopWorktreeComponentSettingsId } from './DesktopPluginSettingsModel';
import { loadDesktopPluginComponentSearch } from './DesktopPluginComponentSearch';
import type { DesktopPluginComponentSearch, DesktopPluginComponentSearchKeys } from './DesktopPluginComponentSearch';

export interface DesktopPluginComponent {
  rowId: string;
  entryId: string;
  module: string;
  title: string;
  description: string;
  artwork: string;
  searchTitles?: string[];
  searchDescriptions?: string[];
}

export interface DesktopPluginComponentView {
  component: DesktopPluginComponent;
  toggle: boolean;
  settings: boolean;
  enabled: boolean;
  phase: string;
  diagnostic: string;
}

function componentTextVariants(meta: Object | undefined, field: string): string[] {
  const literal = getString(meta, field);
  if (literal !== undefined) { return literal ? [literal] : []; }
  const message = getRecord(meta, field);
  if (message === undefined) { return []; }
  return Object.keys(message).map((locale: string): string => getString(message, locale) ?? '')
    .filter((text: string): boolean => text.length > 0);
}

export function desktopPluginComponents(value: Object, locale: string = ''): DesktopPluginComponent[] {
  const rows: DesktopPluginComponent[] = [];
  const seen = new Set<string>();
  for (const row of getArray(value, 'rows') ?? []) {
    const rowId = getString(row, 'rowId') ?? '';
    if (!rowId || seen.has(rowId)) { continue; }
    seen.add(rowId);
    const meta = getRecord(row, 'meta');
    rows.push({ rowId: rowId, entryId: getString(row, 'entryId') ?? '', module: getString(row, 'moduleName') ?? '',
      title: desktopLocalizedText(meta, 'title', locale) || rowId,
      description: desktopLocalizedText(meta, 'description', locale),
      artwork: desktopPluginIcon(getString(meta, 'icon') ?? ''),
      searchTitles: componentTextVariants(meta, 'title'), searchDescriptions: componentTextVariants(meta, 'description') });
  }
  return rows;
}

@Component
export struct DesktopPluginBundleComponents {
  @Prop @Watch('indexChanged') rows: DesktopPluginComponentView[] = [];
  @Prop busy: boolean = false;
  onSettings: (rowId: string) => void = (_rowId: string): void => {};
  onToggle: (entryId: string, enabled: boolean) => void = (_entryId: string, _enabled: boolean): void => {};
  @State private query: string = '';
  @State private shownRows: DesktopPluginComponentView[] = [];
  @State private searchPending: boolean = false;
  @State private searchFailed: boolean = false;
  private searchIndex?: DesktopPluginComponentSearch;
  private searchRevision: number = 0;

  aboutToAppear(): void { this.indexChanged(); }
  aboutToDisappear(): void { this.searchRevision++; this.searchIndex = undefined; }

  private indexChanged(): void {
    this.searchIndex = undefined;
    this.updateSearch();
  }

  private queryChanged(value: string): void {
    if (this.query === value) { return; }
    this.query = value;
    this.updateSearch();
  }

  private updateSearch(): void {
    const revision = ++this.searchRevision;
    this.searchFailed = false;
    if (!this.query.trim()) {
      this.shownRows = this.rows;
      this.searchPending = false;
    } else if (this.searchIndex !== undefined) {
      this.showMatches(this.searchIndex);
    } else {
      this.shownRows = [];
      this.searchPending = true;
      this.prepareSearch(revision);
    }
  }

  private async prepareSearch(revision: number): Promise<void> {
    try {
      const factory = await loadDesktopPluginComponentSearch();
      if (revision !== this.searchRevision) { return; }
      const keys = this.rows.map((row: DesktopPluginComponentView): DesktopPluginComponentSearchKeys => ({
        fuzzy: [row.component.rowId, row.component.module, ...(row.component.searchTitles ?? [row.component.title])],
        substring: row.component.searchDescriptions ?? [row.component.description]
      }));
      const index = factory(keys);
      this.searchIndex = index;
      this.showMatches(index);
    } catch (_) {
      if (revision === this.searchRevision) {
        this.searchPending = false;
        this.searchFailed = true;
      }
    }
  }

  private showMatches(index: DesktopPluginComponentSearch): void {
    const rows = this.rows;
    this.shownRows = index(this.query).map((position: number): DesktopPluginComponentView => rows[position]);
    this.searchPending = false;
  }

  private partsSummary(): string {
    const resources = this.getUIContext().getHostContext()?.resourceManager;
    if (resources === undefined) { return ''; }
    const running = this.rows.filter((row: DesktopPluginComponentView): boolean => row.enabled && row.phase === 'active').length;
    const off = this.rows.filter((row: DesktopPluginComponentView): boolean => !row.enabled).length;
    const failed = this.rows.filter((row: DesktopPluginComponentView): boolean => row.phase === 'failed').length;
    const labels: string[] = [resources.getStringSync($r('app.string.desktop_plugin_component_count_total'), String(this.rows.length))];
    if (running > 0) {
      labels.push(resources.getStringSync($r('app.string.desktop_plugin_component_count_running'), String(running)));
    }
    if (off > 0) { labels.push(resources.getStringSync($r('app.string.desktop_plugin_component_count_off'), String(off))); }
    if (failed > 0) {
      labels.push(resources.getStringSync($r('app.string.desktop_plugin_component_count_failed'), String(failed)));
    }
    return labels.join(' · ');
  }

  private status(row: DesktopPluginComponentView): Resource {
    if (row.phase === 'failed') { return $r('app.string.desktop_plugin_component_failed'); }
    if (row.phase === 'loading' || row.phase === 'pending' || row.phase === 'unloading') {
      return $r('app.string.desktop_plugin_component_changing');
    }
    return row.enabled ? $r('app.string.desktop_plugin_component_enabled') : $r('app.string.desktop_plugin_component_disabled');
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_plugin_component_search_title')).fontSize(17).fontWeight(FontWeight.Medium)
        if (this.rows.length > 0) {
          Text(this.partsSummary()).key('desktopPluginComponentCounts').fontSize(12).fontColor($r('sys.color.font_tertiary'))
            .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).textAlign(TextAlign.End)
        }
      }.width('100%')
      if (this.rows.length > 10) {
        TextInput({ text: this.query, placeholder: $r('app.string.desktop_plugin_component_search_filter') })
          .key('desktopPluginComponentsFilter').width('100%')
          .accessibilityText($r('app.string.desktop_plugin_component_search_filter'))
          .onChange((value: string): void => { this.queryChanged(value); })
      }
      ForEach(this.shownRows, (row: DesktopPluginComponentView): void => {
        Row({ space: 12 }) {
          DesktopPluginArtwork({ icon: row.component.artwork, packageName: row.component.module, component: true,
            artworkSize: 30 })
          Column({ space: 4 }) {
            Text(row.component.title).fontSize(14).fontWeight(FontWeight.Medium)
            Text(row.component.description || row.component.module).fontSize(12).fontColor($r('sys.color.font_secondary'))
            Text(this.status(row)).fontSize(12).fontColor($r('sys.color.font_secondary'))
            if (row.diagnostic) {
              Text(row.diagnostic).fontSize(12).fontColor($r('app.color.workspace_status_error'))
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          if (row.settings) {
            Button($r('app.string.desktop_plugin_component_configure'), { buttonStyle: ButtonStyleMode.TEXTUAL })
              .key(desktopWorktreeComponentSettingsId(row.component.rowId))
              .id(desktopWorktreeComponentSettingsId(row.component.rowId)).enabled(!this.busy)
              .onClick((): void => { this.onSettings(row.component.rowId); })
          }
          if (row.toggle) {
            Toggle({ type: ToggleType.Switch, isOn: row.enabled }).enabled(!this.busy)
              .key('desktopPluginEntryToggle-' + row.component.entryId).accessibilityText(row.component.title)
              .onChange((enabled: boolean): void => {
                if (enabled !== row.enabled) { this.onToggle(row.component.entryId, enabled); }
              })
          }
        }.key('desktopPluginComponent-' + row.component.rowId).width('100%').padding(10).borderRadius(10)
          .backgroundColor($r('app.color.workspace_panel'))
      }, (row: DesktopPluginComponentView): string => JSON.stringify(row))
      if (this.rows.length === 0) {
        Text($r('app.string.desktop_plugin_component_search_empty')).fontSize(13)
          .fontColor($r('sys.color.font_secondary'))
      } else if (this.searchFailed) {
        Text($r('app.string.desktop_plugin_component_search_error')).fontSize(13)
          .fontColor($r('sys.color.font_secondary'))
      } else if (!this.searchPending && this.shownRows.length === 0) {
        Text($r('app.string.desktop_plugin_component_search_no_matches')).key('desktopPluginComponentsNoMatches').fontSize(13)
          .fontColor($r('sys.color.font_secondary'))
      }
    }.key('desktopPluginBundleComponents').width('100%').alignItems(HorizontalAlign.Start)
  }
}
