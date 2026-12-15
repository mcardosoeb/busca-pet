// Endereço do servidor da busca compartilhada (pasta server/).
// Quando o app é aberto pelo próprio servidor, fica vazio (mesmo endereço).
// Quando aberto pelo GitHub Pages, aponta para o servidor publicado.
const REMOTE_SERVER = 'https://busca-pet-production.up.railway.app';

export const API_BASE = location.hostname.endsWith('github.io') ? REMOTE_SERVER : '';
