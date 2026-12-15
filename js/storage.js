// Persistência da busca ativa no navegador (sobrevive a recarregar a página).

const KEY = 'buscapet:search:v1';

export function loadSearch() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSearch(search) {
  try {
    localStorage.setItem(KEY, JSON.stringify(search));
    return true;
  } catch (err) {
    console.warn('Não foi possível salvar a busca', err);
    return false;
  }
}

export function clearSearch() {
  localStorage.removeItem(KEY);
}
