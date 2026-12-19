// Valores iniciais compartilhados pelo banco local (SQLite) e pelo banco da Netlify (Blobs).
export const DEFAULT_GOALS = [
  { key: 'javascript', name: 'JavaScript', icon: 'js', position: 1 },
  { key: 'python', name: 'Python', icon: 'py', position: 2 },
  { key: 'html', name: 'HTML', icon: 'html', position: 3 },
  { key: 'css', name: 'CSS', icon: 'css', position: 4 },
];

// Chaves da tabela "meta" que o navegador pode ler e gravar. Segredos internos ficam fora desta lista.
export const PUBLIC_META_KEYS = ['profile', 'chara'];
