/** Sidebar commands and button labels from the bundled WebUI workspace dictionary. */
export interface DesktopWorkspaceMenuLabels {
  pin: string;
  unpin: string;
  rename: string;
  markRead: string;
  markUnread: string;
  fork: string;
  copyId: string;
  archive: string;
  unarchive: string;
  deleteWorkspace: string;
  workspaceActions: string;
  sessionActions: string;
  createInWorkspace: string;
  restoreAction: string;
  openAside: string;
  reveal: string;
  revealInFinder: string;
  revealFailed: string;
}

const LABELS: Record<string, DesktopWorkspaceMenuLabels> = {
  'zh': {
    pin: '置顶会话',
    unpin: '取消置顶',
    rename: '重命名',
    markRead: '标为已读',
    markUnread: '标为未读',
    fork: '分叉会话',
    copyId: '复制 Session ID',
    archive: '归档会话',
    unarchive: '取消归档',
    deleteWorkspace: '删除工作区',
    workspaceActions: '工作区“{name}”的操作',
    sessionActions: '会话“{name}”的操作',
    createInWorkspace: '在“{name}”中新建会话',
    restoreAction: '取消归档',
    openAside: '在右侧打开',
    reveal: '在文件夹显示',
    revealInFinder: '在 Finder 中显示',
    revealFailed: '无法显示文件位置，请重试'
  },
  'en': {
    pin: 'Pin session',
    unpin: 'Unpin session',
    rename: 'Rename',
    markRead: 'Mark as read',
    markUnread: 'Mark as unread',
    fork: 'Fork session',
    copyId: 'Copy Session ID',
    archive: 'Archive session',
    unarchive: 'Unarchive session',
    deleteWorkspace: 'Delete workspace',
    workspaceActions: 'Workspace actions for {name}',
    sessionActions: 'Session actions for {name}',
    createInWorkspace: 'New session in {name}',
    restoreAction: 'Unarchive',
    openAside: 'Open on the right',
    reveal: 'Show in folder',
    revealInFinder: 'Show in Finder',
    revealFailed: 'Could not show the file location. Try again.'
  },
  'ja': {
    pin: 'セッションをピン留め',
    unpin: 'セッションのピン留めを解除',
    rename: '名前を変更',
    markRead: '既読にする',
    markUnread: '未読にする',
    fork: 'セッションをフォーク',
    copyId: 'セッションIDをコピー',
    archive: 'セッションをアーカイブ',
    unarchive: 'セッションのアーカイブを解除',
    deleteWorkspace: 'ワークスペースを削除',
    workspaceActions: '{name} のワークスペース操作',
    sessionActions: '{name} のセッション操作',
    createInWorkspace: '{name} で新しいセッション',
    restoreAction: 'アーカイブを解除',
    openAside: '右側に開く',
    reveal: 'フォルダーに表示',
    revealInFinder: 'Finder に表示',
    revealFailed: 'ファイルの場所を表示できませんでした。もう一度お試しください。'
  },
  'es': {
    pin: 'Fijar sesión',
    unpin: 'Desfijar sesión',
    rename: 'Cambiar nombre',
    markRead: 'Marcar como leído',
    markUnread: 'Marcar como no leído',
    fork: 'Crear una bifurcación de la sesión',
    copyId: 'Copiar ID de sesión',
    archive: 'Sesión de archivo',
    unarchive: 'Desarchivar sesión',
    deleteWorkspace: 'Eliminar espacio de trabajo',
    workspaceActions: 'Acciones del espacio de trabajo para {name}',
    sessionActions: 'Acciones de sesión para {name}',
    createInWorkspace: 'Nueva sesión en {name}',
    restoreAction: 'Desarchivar',
    openAside: 'Abrir a la derecha',
    reveal: 'Mostrar en la carpeta',
    revealInFinder: 'Mostrar en Finder',
    revealFailed: 'No se pudo mostrar la ubicación del archivo. Intentar otra vez.'
  },
  'fr': {
    pin: 'Épingler la session',
    unpin: 'Désépingler la session',
    rename: 'Renommer',
    markRead: 'Marquer comme lu',
    markUnread: 'Marquer comme non lu',
    fork: 'Créer une branche de la session',
    copyId: 'Copier l\'ID de session',
    archive: 'Séance d\'archivage',
    unarchive: 'Session de désarchivage',
    deleteWorkspace: 'Supprimer l\'espace de travail',
    workspaceActions: 'Actions de l\'espace de travail pour {name}',
    sessionActions: 'Actions de session pour {name}',
    createInWorkspace: 'Nouvelle séance dans {name}',
    restoreAction: 'Désarchiver',
    openAside: 'Ouvrir à droite',
    reveal: 'Afficher dans le dossier',
    revealInFinder: 'Afficher dans le Finder',
    revealFailed: "Impossible d'afficher l'emplacement du fichier. Essayer à nouveau."
  },
  'de': {
    pin: 'Sitzung anheften',
    unpin: 'Sitzung lösen',
    rename: 'Umbenennen',
    markRead: 'Als gelesen markieren',
    markUnread: 'Als ungelesen markieren',
    fork: 'Sitzung abzweigen',
    copyId: 'Sitzungs-ID kopieren',
    archive: 'Archivsitzung',
    unarchive: 'Sitzung dearchivieren',
    deleteWorkspace: 'Arbeitsbereich löschen',
    workspaceActions: 'Arbeitsbereichsaktionen für {name}',
    sessionActions: 'Sitzungsaktionen für {name}',
    createInWorkspace: 'Neue Sitzung in {name}',
    restoreAction: 'Dearchivieren',
    openAside: 'Rechts öffnen',
    reveal: 'Im Ordner anzeigen',
    revealInFinder: 'Im Finder anzeigen',
    revealFailed: 'Der Dateispeicherort konnte nicht angezeigt werden. Versuchen Sie es erneut.'
  },
  'ru': {
    pin: 'Закрепить сеанс',
    unpin: 'Открепить сеанс',
    rename: 'Переименовать',
    markRead: 'Отметить как прочитанное',
    markUnread: 'Отметить как непрочитанное',
    fork: 'Создать ответвление сеанса',
    copyId: 'Копировать идентификатор сеанса',
    archive: 'Архив сеанса',
    unarchive: 'Разархивировать сеанс',
    deleteWorkspace: 'Удалить рабочую область',
    workspaceActions: 'Действия рабочей области для {name}',
    sessionActions: 'Действия сеанса для {name}',
    createInWorkspace: 'Новая сессия в {name}',
    restoreAction: 'Разархивировать',
    openAside: 'Открыть справа',
    reveal: 'Показать в папке',
    revealInFinder: 'Показать в Finder',
    revealFailed: 'Не удалось показать местоположение файла. Попробуйте еще раз.'
  },
  'pt': {
    pin: 'Fixar sessão',
    unpin: 'Desafixar sessão',
    rename: 'Renomear',
    markRead: 'Marcar como lido',
    markUnread: 'Marcar como não lido',
    fork: 'Bifurcar sessão',
    copyId: 'Copiar ID da sessão',
    archive: 'Sessão de arquivamento',
    unarchive: 'Desarquivar sessão',
    deleteWorkspace: 'Excluir espaço de trabalho',
    workspaceActions: 'Ações do espaço de trabalho para {name}',
    sessionActions: 'Ações de sessão para {name}',
    createInWorkspace: 'Nova sessão em {name}',
    restoreAction: 'Desarquivar',
    openAside: 'Abrir à direita',
    reveal: 'Mostrar na pasta',
    revealInFinder: 'Mostrar no Finder',
    revealFailed: 'Não foi possível mostrar o local do arquivo. Tente novamente.'
  }
};

export function desktopWorkspaceMenuLabels(locale: string): DesktopWorkspaceMenuLabels {
  return LABELS[locale] ?? LABELS['en'];
}

export function desktopWorkspaceActionName(template: string, title: string): string {
  return template.split('{name}').join(title);
}
