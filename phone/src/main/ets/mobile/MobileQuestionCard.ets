import type { AskUserQuestionAnswerItem, PendingChoice, PendingItem, PendingQuestion, QuestionWait } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { isNativeDark, Light, accentTint, neutralTint } from './MobileTheme';
import { MarkdownView } from './MarkdownView';

interface SavedQuestion {
  selected: string[];
  custom: string;
  skipped: boolean;
}

function recommended(label: string): boolean {
  return /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i.test(label);
}

function labelWithoutBadge(label: string): string {
  return label.replace(/\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i, '') || label;
}

function initialAnswer(question: PendingQuestion): SavedQuestion {
  const selected: string[] = [];
  if (question.canSkip && !question.planReview) {
    for (let i = 0; i < question.choices.length && (question.multiSelect || i === 0); i++) {
      const choice: PendingChoice = question.choices[i];
      if (recommended(choice.label)) {
        selected.push(choice.id);
      }
    }
  }
  return { selected: selected, custom: '', skipped: false };
}

@Observed
export class MobileQuestionDraft {
  questions: PendingQuestion[] = [];
  index: number = 0;
  selected: string[] = [];
  custom: string = '';
  skipped: boolean = false;
  minimized: boolean = false;
  takingTime: boolean = false;
  submitting: boolean = false;
  failed: boolean = false;
  private saved: SavedQuestion[] = [];

  initialize(questions: PendingQuestion[]): void {
    this.questions = questions;
    this.saved = questions.map((question: PendingQuestion): SavedQuestion => initialAnswer(question));
    if (questions.length > 0) {
      this.restore(0);
    }
  }

  private restore(index: number): void {
    this.index = index;
    this.selected = this.saved[index].selected.slice();
    this.custom = this.saved[index].custom;
    this.skipped = this.saved[index].skipped;
    this.failed = false;
  }

  private store(): void {
    this.saved[this.index] = { selected: this.selected.slice(), custom: this.custom, skipped: this.skipped };
  }

  current(): PendingQuestion {
    return this.questions[this.index];
  }

  toggle(id: string): void {
    if (this.submitting) { return; }
    const question: PendingQuestion = this.current();
    if (!question.choices.some((choice: PendingChoice): boolean => choice.id === id)) { return; }
    this.skipped = false;
    this.failed = false;
    if (!question.multiSelect) { this.custom = ''; }
    if (this.selected.indexOf(id) >= 0) {
      this.selected = this.selected.filter((other: string): boolean => other !== id);
    } else {
      this.selected = question.multiSelect ? this.selected.concat([id]) : [id];
    }
  }

  edit(text: string): void {
    const question: PendingQuestion = this.current();
    if (this.submitting || !question.allowFreeText || this.custom === text) { return; }
    this.custom = text;
    this.skipped = false;
    this.failed = false;
    if (!question.multiSelect && text.trim().length > 0) {
      // 单选的补充文字是自定义答复。计划审核时填写文字代表要求修改。
      this.selected = [];
    }
  }

  previous(): void {
    if (this.index === 0 || this.submitting) { return; }
    this.store();
    this.restore(this.index - 1);
  }

  canSubmit(): boolean {
    return !this.submitting && (this.selected.length > 0 || this.custom.trim().length > 0 || this.skipped);
  }

  async submit(send: (answers: AskUserQuestionAnswerItem[]) => Promise<boolean>, skip: boolean = false): Promise<void> {
    if (this.submitting || !this.questions.length) { return; }
    if (skip) {
      if (!this.current().canSkip || this.current().planReview) { return; }
      this.skipped = true;
      this.selected = [];
      this.custom = '';
    }
    if (!this.canSubmit()) { return; }
    this.store();
    if (this.index + 1 < this.questions.length) {
      this.restore(this.index + 1);
      return;
    }
    const answers: AskUserQuestionAnswerItem[] = [];
    for (let i = 0; i < this.questions.length; i++) {
      const question: PendingQuestion = this.questions[i];
      const saved: SavedQuestion = this.saved[i];
      const custom: string = saved.custom.trim();
      if (!saved.skipped && !custom && !saved.selected.length) {
        this.restore(i);
        return;
      }
      const item: AskUserQuestionAnswerItem = { id: question.id, selected: saved.selected.slice() };
      if (custom) { item.custom = custom; }
      answers.push(item);
    }
    this.submitting = true;
    this.failed = false;
    try {
      if (await send(answers)) {
        return;
      }
    } catch (err) { /* 保留全部题目的原始草稿。 */ }
    this.failed = true;
    this.submitting = false;
  }

  async cancel(discard: () => Promise<boolean>): Promise<void> {
    if (this.submitting) { return; }
    this.submitting = true;
    try {
      if (await discard()) { return; }
    } catch (err) { /* 确认失败时保留原卡片。 */ }
    this.failed = true;
    this.submitting = false;
  }
}

// 异步请求的对象身份决定草稿归属，同名题目和不同主机之间不复用。
const questionDrafts: WeakMap<PendingItem, MobileQuestionDraft> = new WeakMap<PendingItem, MobileQuestionDraft>();

export function questionDraftFor(item: PendingItem): MobileQuestionDraft {
  const cached: MobileQuestionDraft | undefined = questionDrafts.get(item);
  if (cached !== undefined) { return cached; }
  const draft: MobileQuestionDraft = new MobileQuestionDraft();
  const fallback: PendingQuestion = {
    id: item.id.substring(item.id.indexOf('#') + 1), title: item.title, header: '', detail: item.detail,
    choices: item.choices, multiSelect: item.multiSelect, allowFreeText: item.allowFreeText,
    planReview: item.id.endsWith('#plan-review'), approveLabel: 'Approve', canSkip: false
  };
  draft.initialize(item.questions && item.questions.length > 0 ? item.questions : [fallback]);
  questionDrafts.set(item, draft);
  return draft;
}

@Component
export struct MobileQuestionCard {
  @State draft: MobileQuestionDraft = new MobileQuestionDraft();
  @Prop @Watch('onWaitVisibilityChanged') waitVisible: boolean = false;
  @State private waitState: string = '';
  @State private waitSeconds: number = 0;
  watchWait: (update: (state: string, seconds: number) => void) => QuestionWait | undefined =
    (): QuestionWait | undefined => undefined;
  private wait: QuestionWait | undefined = undefined;
  @Prop canCancel: boolean = false;
  @Prop bodySize: number = 15;
  @Prop codeSize: number = 13;
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  sendAnswer: (answers: AskUserQuestionAnswerItem[]) => Promise<boolean> =
    (_answers: AskUserQuestionAnswerItem[]): Promise<boolean> => Promise.resolve(false);
  cancelGroup: () => Promise<boolean> = (): Promise<boolean> => Promise.resolve(false);
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.onWaitVisibilityChanged();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.wait?.dispose();
    this.wait = undefined;
  }

  private onWaitVisibilityChanged(): void {
    this.wait?.dispose();
    this.wait = undefined;
    this.waitState = '';
    this.waitSeconds = 0;
    if (!this.active || !this.waitVisible) { return; }
    this.wait = this.watchWait((state: string, seconds: number): void => {
      if (!this.active || !this.waitVisible) { return; }
      this.waitState = state;
      this.waitSeconds = seconds;
    });
    if (this.draft.takingTime) { this.wait?.takeTime(); }
  }

  private takeTime(): void {
    if (this.wait === undefined) { return; }
    this.draft.takingTime = true;
    this.wait.takeTime();
  }

  private confirmDiscard(): void {
    if (!this.canCancel || this.draft.submitting) { return; }
    const current: MobileQuestionDraft = this.draft;
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_questions_discard'),
      message: $r('app.string.mobile_questions_discard_message'),
      primaryButton: { value: $r('app.string.mobile_questions_keep'), action: (): void => {} },
      secondaryButton: {
        value: $r('app.string.mobile_questions_cancel'),
        fontColor: Light.DANGER,
        action: (): void => {
          if (this.active && this.canCancel && current === this.draft) {
            this.draft.cancel(this.cancelGroup);
          }
        }
      }
    });
  }

  private choiceTitle(choice: PendingChoice): ResourceStr {
    const current: PendingQuestion = this.draft.current();
    if (current.planReview) {
      if (choice.label === current.approveLabel) { return $r('app.string.mobile_plan_approve'); }
      if (choice.label === 'Keep planning') { return $r('app.string.mobile_plan_keep'); }
      return choice.label;
    }
    return labelWithoutBadge(choice.label);
  }

  @Builder
  Choice(choice: PendingChoice) {
    Row({ space: 10 }) {
      Column({ space: 4 }) {
        Row({ space: 6 }) {
          Text(this.choiceTitle(choice))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
            .layoutWeight(1)
          if (!this.draft.current().planReview && recommended(choice.label)) {
            Text($r('app.string.mobile_questions_recommended'))
              .fontSize(11)
              .fontColor(Light.ACCENT)
          }
        }
        .width('100%')
        if (choice.detail.length > 0) {
          Text(this.draft.current().planReview && choice.label === this.draft.current().approveLabel
            ? $r('app.string.mobile_plan_approve_detail') : this.draft.current().planReview && choice.label === 'Keep planning'
            ? $r('app.string.mobile_plan_keep_detail') : choice.detail)
            .fontSize(12)
            .lineHeight(17)
            .fontColor(Light.TEXT_SECONDARY)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      if (this.draft.selected.indexOf(choice.id) >= 0) {
        SymbolGlyph($r('sys.symbol.checkmark_circle'))
          .fontSize(20)
          .fontColor([Light.ACCENT])
      } else {
        Column()
          .width(18)
          .height(18)
          .borderRadius(this.draft.current().multiSelect ? 5 : 9)
          .border({ width: 1, color: Light.CONTROL_BORDER })
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({ left: 13, right: 12, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(this.draft.selected.indexOf(choice.id) >= 0 ? Light.ACCENT_SOFT : Light.PRESS_BG)
    .accessibilityGroup(true)
    .accessibilitySelected(this.draft.selected.indexOf(choice.id) >= 0)
    .enabled(!this.draft.submitting)
    .stateStyles({ pressed: { .opacity(0.76) } })
    .onClick((): void => {
      this.takeTime();
      this.draft.toggle(choice.id);
    })
  }

  @Builder
  QuestionContent() {
    Column({ space: 8 }) {
      if (this.draft.current().detail.length > 0) {
        MarkdownView({
          text: this.draft.current().detail,
          textColor: Light.TEXT,
          secondaryColor: Light.TEXT_SECONDARY,
          accentColor: Light.ACCENT,
          codeBackground: Light.SURFACE_ALT,
          dividerColor: Light.DIVIDER,
          bodyFamily: this.bodyFamily,
          codeFamily: this.codeFamily,
          bodySize: this.bodySize,
          codeSize: this.codeSize
        })
      }
      ForEach(this.draft.current().choices, (choice: PendingChoice) => {
        this.Choice(choice)
      }, (choice: PendingChoice, i: number) => this.draft.current().id + ':' + i + ':' + choice.id)
      if (this.draft.current().allowFreeText) {
        TextArea({
          text: this.draft.custom,
          placeholder: this.draft.current().planReview ? $r('app.string.mobile_plan_feedback')
            : this.draft.current().choices.length > 0 && this.draft.current().multiSelect
              ? $r('app.string.mobile_question_extra') : $r('app.string.mobile_question_input')
        })
          .width('100%')
          .constraintSize({ minHeight: 50, maxHeight: 144 })
          .fontSize(14)
          .fontColor(Light.TEXT)
          .placeholderColor(Light.TEXT_TERTIARY)
          .backgroundColor(Light.FIELD_BG)
          .borderRadius(14)
          .enabled(!this.draft.submitting)
          .onFocus((): void => { this.wait?.focus(true); })
          .onBlur((): void => { this.wait?.focus(false); })
          .onChange((text: string): void => {
            if (text !== this.draft.custom) { this.takeTime(); }
            this.draft.edit(text);
          })
      }
      if (this.draft.failed) {
        Text($r('app.string.mobile_question_failed'))
          .fontSize(12)
          .fontColor(Light.DANGER)
      }
      Row({ space: 6 }) {
        if (this.draft.questions.length > 1 && this.draft.index > 0) {
          Button() {
            Text($r('app.string.mobile_questions_previous'))
              .fontSize(14)
              .fontWeight(600)
              .fontColor(isNativeDark() ? Light.TEXT : '#1F2937')
          }
          .height(44)
          .padding({ left: 16, right: 16 })
          .backgroundColor(immersiveMaterialSupported() ? neutralTint() : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .enabled(!this.draft.submitting)
          .onClick((): void => { this.takeTime(); this.draft.previous(); })
        }
        if (this.draft.current().canSkip && !this.draft.current().planReview) {
          Button($r('app.string.mobile_questions_skip'))
            .constraintSize({ minHeight: 44 })
            .fontSize(14)
            .fontColor(Light.TEXT_SECONDARY)
            .backgroundColor(Color.Transparent)
            .enabled(!this.draft.submitting)
            .onClick((): void => { this.takeTime(); this.draft.submit(this.sendAnswer, true); })
        }
        Button() {
          Text(this.draft.submitting ? $r('app.string.mobile_question_sending')
            : this.draft.index + 1 < this.draft.questions.length ? $r('app.string.mobile_questions_next')
            : this.draft.current().planReview && this.draft.custom.trim().length > 0 ? $r('app.string.mobile_plan_send_feedback')
            : $r('app.string.mobile_question_submit'))
            .fontSize(14)
            .fontWeight(600)
            .fontColor(Color.White)
        }
        .height(44)
        .layoutWeight(1)
        .padding(0)
        .backgroundColor(immersiveMaterialSupported() ? accentTint() : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .enabled(this.draft.canSubmit())
        .onClick((): void => { this.takeTime(); this.draft.submit(this.sendAnswer); })
      }
      .width('100%')
    }
    .width('100%')
  }

  @Builder
  WaitStatus() {
    Row({ space: 8 }) {
      if (this.waitState === 'counting' || this.waitState === 'focused') {
        Text(this.waitState === 'focused' ? $r('app.string.mobile_question_paused', this.waitSeconds)
          : $r('app.string.mobile_question_countdown', this.waitSeconds))
          .fontSize(13)
          .fontColor(Light.TEXT_SECONDARY)
          .layoutWeight(1)
        Button($r('app.string.mobile_question_take_time'))
          .constraintSize({ minHeight: 44 })
          .fontSize(14)
          .fontColor(Light.ACCENT)
          .backgroundColor(Light.PRESS_BG)
          .onClick((): void => { this.takeTime(); })
      } else if (this.waitState === 'rejecting') {
        Text($r('app.string.mobile_question_auto_reject', this.waitSeconds))
          .fontSize(13)
          .fontColor(Light.WARNING)
      } else {
        Text(this.waitState === 'expired' ? $r('app.string.mobile_question_expiring')
          : this.waitState === 'held' ? $r('app.string.mobile_question_held') : $r('app.string.mobile_question_waiting'))
          .fontSize(13)
          .fontColor(Light.TEXT_SECONDARY)
      }
    }
    .width('100%')
  }

  build() {
    Column({ space: 9 }) {
      Row({ space: 8 }) {
        SymbolGlyph($r('sys.symbol.questionmark_circle'))
          .fontSize(18)
          .fontColor([Light.ACCENT])
        Text(this.draft.current().planReview ? $r('app.string.mobile_plan_review')
          : this.draft.current().header || $r('app.string.mobile_questions_title'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.ACCENT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.draft.questions.length > 1) {
          Text((this.draft.index + 1) + ' / ' + this.draft.questions.length)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.chevron_down'))
            .fontSize(13)
            .fontColor([Light.TEXT_SECONDARY])
            .rotate({ angle: this.draft.minimized ? 0 : 180 })
        }
        .width(34)
        .height(34)
        .backgroundColor(Color.Transparent)
        .accessibilityText(this.draft.minimized ? $r('app.string.mobile_questions_expand') : $r('app.string.mobile_questions_minimize'))
        .onClick((): void => { this.draft.minimized = !this.draft.minimized; })
        if (this.canCancel) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark'))
              .fontSize(13)
              .fontColor([Light.TEXT_SECONDARY])
          }
          .width(34)
          .height(34)
          .backgroundColor(Light.PRESS_BG)
          .accessibilityText($r('app.string.mobile_questions_discard'))
          .enabled(!this.draft.submitting)
          .onClick((): void => { this.confirmDiscard(); })
        }
      }
      .width('100%')
      if (this.waitState) {
        this.WaitStatus()
      }
      Text(this.draft.current().planReview ? $r('app.string.mobile_plan_question') : this.draft.current().title)
        .fontSize(16)
        .lineHeight(23)
        .fontWeight(FontWeight.Medium)
        .fontColor(Light.TEXT)
        .maxLines(this.draft.minimized ? 2 : 10000)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
      if (!this.draft.minimized) {
        if (!this.draft.current().planReview && this.draft.current().choices.length > 0) {
          Text(this.draft.skipped ? $r('app.string.mobile_questions_skipped')
            : this.draft.current().multiSelect ? $r('app.string.mobile_question_multi') : $r('app.string.mobile_question_single'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        this.QuestionContent()
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .enabled(this.waitState !== 'expired')
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) { this.wait?.holdTimeout(); }
    })
    .onFocus((): void => { this.wait?.holdTimeout(); })
  }
}
