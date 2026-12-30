/**
 * Local, name-only attachment preview classification.
 * Sources: dsh-core .52 documentpreview/src registrations, CODE_HIGHLIGHT_EXTENSIONS,
 * and phone/src/main/ets/mobile/MobileFileArtwork.ets.
 * URLs and MIME types are never parsed or treated as attachment names.
 */

const NAMED_TEXT_FILES: Set<string> = new Set<string>([
  '.bash_profile', '.bashrc', '.profile', '.zprofile', '.zshrc',
  '.env', '.env.local', '.env.development', '.env.production', '.env.test', '.env.example', '.env.sample',
  '.gitattributes', '.gitconfig', '.gitignore', '.gitmodules', '.mailmap', 'commit_editmsg',
  'bsdmakefile', 'gnumakefile', 'makefile',
  'dockerfile', 'dockerfile.dev', 'dockerfile.prod', 'dockerfile.test', 'dockerfile.local',
  'gemfile', 'guardfile', 'podfile', 'rakefile',
  'changelog', 'contributing', 'readme'
]);

const TEXT_EXTENSIONS: Set<string> = new Set<string>([
  'txt', 'text', 'log',
  'md', 'markdown', 'mdx', 'rst',
  'json', 'json5', 'jsonc', 'jsonl', 'ndjson', 'ipynb',
  'ets',
  'ts', 'tsx', 'mts', 'cts',
  'js', 'jsx', 'mjs', 'cjs', 'es6',
  'c', 'h', 'c++', 'cc', 'cpp', 'cxx', 'h++', 'hh', 'hpp', 'hxx', 'ipp', 'tpp',
  'py', 'pyw', 'pyi', 'pyx',
  'java', 'kt', 'kts', 'kotlin',
  'css', 'scss', 'sass', 'less',
  'html', 'htm', 'xhtml', 'xml', 'xsd', 'xsl', 'xslt', 'dtd', 'plist', 'svg',
  'ini', 'cfg', 'conf', 'properties', 'yml', 'yaml', 'toml', 'env',
  'rs', 'go', 'sh', 'bash', 'zsh', 'fish', 'csh', 'ksh', 'tcsh',
  'sql',
  'rb', 'rake', 'gemspec',
  'swift', 'php', 'php3', 'php4', 'php5', 'phps', 'phtml',
  'cs', 'csx', 'scala', 'sc', 'lua', 'r', 'rmd', 'jl', 'dart', 'zig', 'sol',
  'clj', 'cljc', 'cljs', 'edn', 'erl', 'escript', 'hrl', 'ex', 'exs', 'hs', 'lhs',
  'fs', 'fsi', 'fsx', 'vb', 'pl', 'pm', 'pod', 't', 'm', 'mm', 'pch',
  'v', 'sv', 'svh', 'groovy', 'gradle',
  'gql', 'graphql', 'proto', 'cmake', 'mak', 'mk',
  'tf', 'tfvars', 'hcl', 'nix', 'vue', 'svelte', 'astro',
  'bat', 'cmd', 'ps1', 'psm1', 'psd1',
  'diff', 'patch', 'http',
  'tex', 'sty', 'cls', 'bib', 'adoc',
  'wat', 'wast'
]);

const DOCUMENT_ONLY_EXTENSIONS: Set<string> = new Set<string>([
  'pdf', 'csv', 'tsv', 'xls', 'xlsx', 'doc', 'docx', 'ppt', 'pptx'
]);

function normalizeAttachmentName(name: string): string {
  if (!name || /[\\/:*?"<>|\x00-\x1f\x7f-\x9f]/.test(name)) return '';
  return name.toLowerCase();
}

function hasListedExtension(name: string, allowed: Set<string>): boolean {
  const dot: number = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) {
    return false;
  }
  return allowed.has(name.slice(dot + 1));
}

function textName(name: string): boolean {
  return NAMED_TEXT_FILES.has(name) || hasListedExtension(name, TEXT_EXTENSIONS);
}

export function isTextAttachment(name: string): boolean {
  return textName(normalizeAttachmentName(name));
}

export function isDocumentAttachment(name: string): boolean {
  const normalized: string = normalizeAttachmentName(name);
  return textName(normalized) || hasListedExtension(normalized, DOCUMENT_ONLY_EXTENSIONS);
}
