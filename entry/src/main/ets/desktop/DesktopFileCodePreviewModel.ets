// Canonical filename languages from the delivered WebUI code-language registry.
const FILE_CODE_LANGUAGES: Map<string, string> = new Map<string, string>([
  ["ts","typescript"], ["tsx","typescript"], ["mts","typescript"], ["cts","typescript"],
  ["js","javascript"], ["jsx","javascript"], ["mjs","javascript"], ["cjs","javascript"],
  ["sh","shellscript"], ["bash","shellscript"], ["zsh","shellscript"],
  ["fish","fish"],
  ["json","json"], ["jsonc","json"], ["jsonl","json"], ["ndjson","json"], ["ipynb","json"],
  ["csv","csv"],
  ["py","python"], ["pyw","python"], ["pyi","python"],
  ["rb","ruby"], ["rake","ruby"], ["gemspec","ruby"],
  ["go","go"],
  ["rs","rust"],
  ["java","java"],
  ["c","c"], ["h","c"],
  ["cc","cpp"], ["cpp","cpp"], ["cxx","cpp"], ["hh","cpp"], ["hpp","cpp"], ["hxx","cpp"],
  ["cs","csharp"],
  ["kt","kotlin"], ["kts","kotlin"],
  ["swift","swift"],
  ["php","php"],
  ["yaml","yaml"], ["yml","yaml"],
  ["toml","toml"],
  ["ini","ini"], ["conf","ini"], ["cfg","ini"], ["properties","ini"],
  ["env","dotenv"],
  ["log","log"],
  ["diff","diff"], ["patch","diff"],
  ["http","http"],
  ["md","markdown"], ["markdown","markdown"],
  ["mdx","mdx"],
  ["rst","rst"],
  ["tex","latex"], ["sty","latex"], ["cls","latex"],
  ["bib","bibtex"],
  ["adoc","asciidoc"],
  ["html","html"], ["htm","html"], ["xhtml","html"],
  ["css","css"],
  ["scss","scss"],
  ["less","less"],
  ["sql","sql"],
  ["xml","xml"], ["xsd","xml"], ["xsl","xml"], ["xslt","xml"], ["plist","xml"], ["svg","xml"],
  ["lua","lua"],
  ["bat","bat"], ["cmd","bat"],
  ["ps1","powershell"], ["psm1","powershell"], ["psd1","powershell"],
  ["r","r"],
  ["jl","julia"],
  ["dart","dart"],
  ["scala","scala"],
  ["clj","clojure"], ["cljs","clojure"], ["edn","clojure"],
  ["erl","erlang"], ["hrl","erlang"],
  ["ex","elixir"], ["exs","elixir"],
  ["hs","haskell"],
  ["fs","fsharp"], ["fsi","fsharp"], ["fsx","fsharp"],
  ["vb","vb"],
  ["pl","perl"], ["pm","perl"],
  ["v","verilog"],
  ["sv","system-verilog"], ["svh","system-verilog"],
  ["graphql","graphql"], ["gql","graphql"],
  ["proto","proto"],
  ["tf","hcl"], ["tfvars","hcl"], ["hcl","hcl"],
  ["nix","nix"],
  ["vue","vue"],
  ["svelte","svelte"],
  ["makefile","make"], ["mk","make"],
  ["cmake","cmake"],
  ["gradle","groovy"], ["groovy","groovy"]
]);

export function desktopFilePreviewCodeLanguage(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : (FILE_CODE_LANGUAGES.get(name.slice(dot + 1).toLowerCase()) ?? '');
}

// The original numbered CodeBlock hides one trailing newline in the rendered source.
export function desktopFileCodeSource(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}
