/* global L */
// Mural de pets perdidos: lista, detalhes, cadastro, "vi este animal aqui" e marcadores no mapa.

import { API_BASE } from './config.js';
import { formatDistance } from './geo.js';

const SPECIES_ICON = { cachorro: '🐶', gato: '🐱', outro: '🐾' };
const OWN_KEY = 'buscapet:myPets';
const $ = (sel) => document.querySelector(sel);

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${API_BASE}/api/pets${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* sem corpo */ }
  if (!res.ok) throw new Error(data?.error || `Erro ${res.status} no servidor`);
  return data;
}

const photoUrl = (pet) => `${API_BASE}/api/pets/${encodeURIComponent(pet.id)}/photo`;

function ownTokens() {
  try { return JSON.parse(localStorage.getItem(OWN_KEY)) || {}; } catch { return {}; }
}
function saveOwnToken(id, token) {
  const all = ownTokens();
  all[id] = token;
  try { localStorage.setItem(OWN_KEY, JSON.stringify(all)); } catch { /* sem armazenamento */ }
}

export function ago(ts) {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'agora há pouco';
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'ontem' : `há ${d} dias`;
}

function when(ts) {
  return new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Link de WhatsApp para um telefone brasileiro (ou internacional já com DDI). */
export function whatsappLink(contact, message) {
  let digits = String(contact || '').replace(/\D/g, '');
  if (digits.length < 8) return null;
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/** Reduz a foto para no máximo 1024 px e converte para JPEG. */
async function compressPhoto(file) {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error('Não consegui ler essa imagem.');
  const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8);
}

function toLocalInput(ts) {
  const d = new Date(ts);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function el(tag, props = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of [].concat(children)) if (c) e.append(c);
  return e;
}

/**
 * @param {{
 *   map: any, toast: Function, getPosition: () => ([number, number] | null),
 *   locate: () => Promise<[number, number]>, getShared: () => ({code: string} | null),
 *   pick: (text: string) => Promise<[number, number] | null>, shareLinkFor: (params: object) => string,
 * }} ctx
 */
export function initPets(ctx) {
  const { map, toast } = ctx;
  const layer = L.layerGroup();
  const trail = L.layerGroup();
  let pets = [];
  let current = null; // pet aberto no detalhe
  let formPlace = null;
  let formPhoto = null;
  let lastRef = null;

  // ---------- Navegação dentro do painel ----------
  function show(view, title) {
    $('#pets-list-view').hidden = view !== 'list';
    $('#pet-detail-view').hidden = view !== 'detail';
    $('#pet-form').hidden = view !== 'form';
    $('#btn-pets-back').hidden = view === 'list';
    $('#pets-title').textContent = title;
    $('#pets-drawer').hidden = false;
    $('#pets-drawer').scrollTop = 0;
  }
  const close = () => { $('#pets-drawer').hidden = true; };

  $('#btn-close-pets').addEventListener('click', close);
  $('#btn-pets-back').addEventListener('click', () => openList());

  // ---------- Lista ----------
  async function openList() {
    show('list', 'Pets perdidos');
    const pos = ctx.getPosition();
    const c = map.getCenter();
    lastRef = pos || [c.lat, c.lng];
    $('#pets-hint').textContent = pos
      ? 'Animais perdidos perto de você, com o lugar onde foram vistos por último.'
      : 'Animais perdidos perto da região do mapa, com o lugar onde foram vistos por último.';
    const ul = $('#pets-list');
    ul.replaceChildren(el('li', { class: 'hint', text: 'Carregando…' }));
    try {
      const data = await api(`?lat=${lastRef[0]}&lon=${lastRef[1]}&km=50`);
      pets = data.pets;
      renderList();
      drawMarkers();
    } catch (err) {
      ul.replaceChildren(el('li', { class: 'hint', text: `Não consegui carregar o mural: ${err.message}` }));
    }
  }

  function thumb(pet, cls) {
    if (pet.hasPhoto) return el('img', { class: cls, src: photoUrl(pet), alt: `Foto de ${pet.name}`, loading: 'lazy' });
    return el('div', { class: `${cls} none`, text: SPECIES_ICON[pet.species] || '🐾' });
  }

  function renderList() {
    const ul = $('#pets-list');
    ul.replaceChildren();
    if (!pets.length) {
      ul.append(el('li', { class: 'hint', text: 'Nenhum pet perdido cadastrado num raio de 50 km. 💚' }));
      return;
    }
    for (const pet of pets) {
      ul.append(el('li', { class: 'pet-card', onclick: () => openDetail(pet) }, [
        thumb(pet, 'pet-thumb'),
        el('span', { class: 'pet-name', text: `${SPECIES_ICON[pet.species] || ''} ${pet.name}` }),
        el('span', { class: 'pet-where', text: `Visto por último ${ago(pet.lastSeen.at)}${pet.distanceKm != null ? ` · a ${formatDistance(pet.distanceKm * 1000)}` : ''}` }),
        el('span', { class: 'pet-meta', text: pet.description || 'Sem descrição' }),
      ]));
    }
  }

  // ---------- Mapa ----------
  function petIcon(pet) {
    const pin = el('div', { class: 'pin' });
    if (pet.hasPhoto) pin.style.backgroundImage = `url("${photoUrl(pet)}")`;
    else pin.textContent = SPECIES_ICON[pet.species] || '🐾';
    const wrap = el('div', { class: 'pet-marker' }, [pin, el('div', { class: 'tag', text: pet.name })]);
    return L.divIcon({ className: '', html: wrap.outerHTML, iconSize: [0, 0], iconAnchor: [0, 23] });
  }

  function popupFor(pet) {
    const box = el('div', { class: 'pet-pop' }, [
      pet.hasPhoto ? el('img', { src: photoUrl(pet), alt: '' }) : null,
      el('b', { text: pet.name }),
      el('div', { text: `Visto por último ${ago(pet.lastSeen.at)} (${when(pet.lastSeen.at)})` }),
      pet.lastSeen.note ? el('div', { text: `“${pet.lastSeen.note}”` }) : null,
      el('button', { text: 'Ver detalhes', onclick: () => { map.closePopup(); openDetail(pet); } }),
    ]);
    return box;
  }

  function drawMarkers() {
    layer.clearLayers();
    for (const pet of pets) {
      L.marker([pet.lastSeen.lat, pet.lastSeen.lon], { icon: petIcon(pet), zIndexOffset: 800, keyboard: false })
        .bindPopup(() => popupFor(pet), { maxWidth: 240 })
        .addTo(layer);
    }
    if (!map.hasLayer(layer)) layer.addTo(map);
    $('#btn-pets').classList.add('active');
  }

  function showOnMap(pet) {
    close();
    if (!pet) {
      if (!pets.length) return toast('Nenhum pet perdido por aqui.');
      drawMarkers();
      fit(pets.map((p) => [p.lastSeen.lat, p.lastSeen.lon]), 16);
      return;
    }
    if (!pets.some((p) => p.id === pet.id)) pets.push(pet);
    drawMarkers();
    trail.clearLayers();
    const pts = pet.sightings.map((s) => [s.lat, s.lon]);
    for (const s of pet.sightings) {
      L.marker([s.lat, s.lon], {
        icon: L.divIcon({ className: '', html: '<div class="sighting-dot"></div>', iconSize: [12, 12], iconAnchor: [6, 6] }),
        keyboard: false,
      }).bindPopup(() => el('div', {}, [
        el('b', { text: `Visto ${ago(s.at)}` }), el('div', { text: when(s.at) }),
        s.note ? el('div', { text: `“${s.note}”` }) : null, s.by ? el('small', { text: `Avisado por ${s.by}` }) : null,
      ])).addTo(trail);
    }
    if (pts.length > 1) L.polyline(pts, { color: '#ea580c', weight: 3, dashArray: '4 8', interactive: false }).addTo(trail);
    trail.addTo(map);
    const all = pts.concat([[pet.lastSeen.lat, pet.lastSeen.lon]]);
    fit(all, 17);
    setTimeout(() => {
      layer.eachLayer((m) => {
        const ll = m.getLatLng();
        if (ll.lat === pet.lastSeen.lat && ll.lng === pet.lastSeen.lon) m.openPopup();
      });
    }, 350);
  }

  /** Enquadra pontos no mapa sem deixá-los atrás do painel inferior ou da barra superior. */
  function fit(points, maxZoom) {
    const panel = $('#panel').getBoundingClientRect();
    const top = $('#topbar').hidden ? 20 : $('#topbar').getBoundingClientRect().bottom + 20;
    const bottom = window.innerWidth >= 760 ? 40 : window.innerHeight - panel.top + 40;
    const side = window.innerWidth >= 760 ? panel.right + 30 : 40;
    let bounds = L.latLngBounds(points);
    if (points.length === 1) bounds = bounds.pad(0.0005);
    map.fitBounds(bounds, { paddingTopLeft: [side, top + 50], paddingBottomRight: [40, bottom], maxZoom });
  }

  $('#btn-pets-map').addEventListener('click', () => showOnMap(null));

  // ---------- Detalhe ----------
  async function openDetail(pet) {
    current = pet;
    renderDetail(pet);
    show('detail', pet.name);
    try {
      const fresh = (await api(`/${encodeURIComponent(pet.id)}`)).pet;
      if (current?.id === fresh.id) {
        current = fresh;
        renderDetail(fresh);
      }
    } catch { /* fica com o que já temos */ }
  }

  function renderDetail(pet) {
    const box = $('#pet-detail-view');
    const token = ownTokens()[pet.id];
    const found = pet.status === 'found';
    const children = [
      thumb(pet, 'pet-photo'),
      el('h3', { text: `${SPECIES_ICON[pet.species] || ''} ${pet.name}` }),
      el('span', { class: `pet-badge${found ? ' found' : ''}`, text: found ? 'Encontrado 🎉' : 'Perdido' }),
      pet.description ? el('p', { text: pet.description }) : null,
      el('div', { class: 'pet-box' }, [
        el('b', { text: `Visto por último ${ago(pet.lastSeen.at)}` }),
        el('div', { text: when(pet.lastSeen.at) }),
        pet.lastSeen.note ? el('div', { text: `“${pet.lastSeen.note}”` }) : null,
      ]),
    ];
    const actions = el('div', { class: 'actions' });
    actions.append(el('button', { class: 'primary', text: '🗺️ Ver no mapa onde foi visto', onclick: () => showOnMap(pet) }));
    if (!found) actions.append(el('button', { text: '👀 Vi este animal', onclick: () => sightingForm(pet, actions) }));
    if (pet.contact) {
      const msg = `Olá! Vi o anúncio do ${pet.name} no Busca Pet.`;
      const wa = whatsappLink(pet.contact, msg);
      if (wa) actions.append(el('a', { class: 'button', href: wa, target: '_blank', rel: 'noopener', text: `💬 WhatsApp: ${pet.contact}` }));
      else actions.append(el('p', { text: `Contato: ${pet.contact}` }));
    }
    if (pet.searchCode && !found) {
      actions.append(el('a', { class: 'button', href: ctx.shareLinkFor({ busca: pet.searchCode }), text: '👥 Ajudar na busca (ver ruas que faltam)' }));
    }
    actions.append(el('button', { text: '📤 Compartilhar anúncio', onclick: () => sharePet(pet) }));
    if (token) {
      actions.append(el('button', {
        class: found ? '' : 'primary',
        text: found ? 'Marcar como perdido de novo' : '🎉 Ele foi encontrado!',
        onclick: () => markFound(pet, token, !found),
      }));
    }
    children.push(actions);
    if (pet.sightings.length) {
      children.push(el('h3', { text: 'Avistamentos' }));
      children.push(el('ul', { class: 'sightings' }, pet.sightings.slice().reverse().map((s) => el('li', {}, [
        el('span', { text: `${when(s.at)}${s.note ? ` — ${s.note}` : ''}` }),
        el('small', { text: `${ago(s.at)}${s.by ? ` · por ${s.by}` : ''}` }),
      ]))));
    }
    box.replaceChildren(el('div', { class: 'pet-detail' }, children));
  }

  function sightingForm(pet, actions) {
    if (actions.querySelector('.sighting-form')) return;
    const note = el('input', { type: 'text', maxlength: '200', placeholder: 'Ex.: atravessando a Av. Brasil' });
    const by = el('input', { type: 'text', maxlength: '30', placeholder: 'Seu nome (opcional)' });
    by.value = localStorage.getItem('buscapet:name') || '';
    const send = async (getPlace) => {
      try {
        const place = await getPlace();
        if (!place) return;
        const res = await api(`/${encodeURIComponent(pet.id)}/sightings`, {
          method: 'POST',
          body: { lat: place[0], lon: place[1], note: note.value, by: by.value, at: Date.now() },
        });
        toast('Obrigado! O avistamento foi registrado.');
        const i = pets.findIndex((p) => p.id === pet.id);
        if (i >= 0) pets[i] = res.pet;
        openDetail(res.pet);
      } catch (err) {
        toast(err.message, 5000);
      }
    };
    const form = el('div', { class: 'sighting-form pet-box' }, [
      el('b', { text: 'Onde você viu?' }),
      el('label', { class: 'field' }, ['Detalhe', note]),
      el('label', { class: 'field' }, ['Quem viu', by]),
      el('div', { class: 'row' }, [
        el('button', { type: 'button', text: '📍 Aqui, agora', onclick: () => send(ctx.locate) }),
        el('button', {
          type: 'button',
          text: 'Escolher no mapa',
          onclick: () => send(async () => {
            close();
            const p = await ctx.pick(`Toque onde você viu ${pet.name}.`);
            show('detail', pet.name);
            return p;
          }),
        }),
      ]),
    ]);
    actions.after(form);
    note.focus();
  }

  async function markFound(pet, token, found) {
    try {
      const res = await api(`/${encodeURIComponent(pet.id)}/found`, { method: 'POST', body: { ownerToken: token, found } });
      toast(found ? `Que notícia boa! ${pet.name} saiu do mural. 💚` : 'O anúncio voltou para o mural.', 4000);
      pets = pets.filter((p) => p.id !== pet.id || !found);
      drawMarkers();
      openDetail(res.pet);
    } catch (err) {
      toast(err.message, 5000);
    }
  }

  async function sharePet(pet) {
    const url = ctx.shareLinkFor({ pet: pet.id });
    const text = `${pet.name} está perdido! Visto por último ${ago(pet.lastSeen.at)}. Veja a foto e onde foi visto:`;
    if (navigator.share) {
      try { await navigator.share({ title: `${pet.name} está perdido`, text, url }); } catch { /* cancelado */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(`${text} ${url}`);
      toast('Link do anúncio copiado.');
    } catch {
      toast(url, 8000);
    }
  }

  // ---------- Cadastro ----------
  function setPlace(latlon, label) {
    formPlace = latlon;
    $('#pf-place').textContent = `✓ ${label} (${latlon[0].toFixed(5)}, ${latlon[1].toFixed(5)})`;
    $('#pf-place').classList.add('ok');
  }

  function openForm(prefill = {}) {
    const form = $('#pet-form');
    form.reset();
    formPhoto = null;
    formPlace = null;
    $('#pf-photo-preview').hidden = true;
    $('#pf-place').textContent = 'Nenhum lugar escolhido.';
    $('#pf-place').classList.remove('ok');
    $('#pf-when').value = toLocalInput(Date.now());
    if (prefill.name) $('#pf-name').value = prefill.name;
    if (prefill.place) setPlace(prefill.place, prefill.placeLabel || 'Lugar escolhido');
    $('#pf-link-wrap').hidden = !ctx.getShared();
    show('form', 'Cadastrar pet perdido');
  }

  $('#btn-pet-new').addEventListener('click', () => openForm(ctx.prefill?.() || {}));

  $('#pf-photo').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      formPhoto = await compressPhoto(file);
      $('#pf-photo-preview').src = formPhoto;
      $('#pf-photo-preview').hidden = false;
    } catch (err) {
      formPhoto = null;
      toast(err.message);
    }
  });

  $('#pf-place-here').addEventListener('click', async () => {
    try {
      setPlace(await ctx.locate(), 'Onde você está');
    } catch (err) {
      toast(err.message, 4500);
    }
  });

  $('#pf-place-map').addEventListener('click', async () => {
    close();
    const p = await ctx.pick('Toque onde o animal foi visto por último.');
    show('form', 'Cadastrar pet perdido');
    if (p) setPlace(p, 'Ponto escolhido no mapa');
  });

  $('#pet-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!formPlace) return toast('Escolha onde o animal foi visto por último.');
    const btn = $('#pf-submit');
    btn.disabled = true;
    btn.textContent = 'Publicando…';
    try {
      const whenTs = $('#pf-when').value ? new Date($('#pf-when').value).getTime() : Date.now();
      const shared = ctx.getShared();
      const res = await api('', {
        method: 'POST',
        body: {
          name: $('#pf-name').value,
          species: $('#pf-species').value,
          description: $('#pf-desc').value,
          contact: $('#pf-contact').value,
          photo: formPhoto,
          lastSeen: { lat: formPlace[0], lon: formPlace[1], at: whenTs, note: $('#pf-note').value },
          searchCode: shared && $('#pf-link').checked ? shared.code : null,
        },
      });
      saveOwnToken(res.pet.id, res.ownerToken);
      pets = [res.pet].concat(pets.filter((p) => p.id !== res.pet.id));
      drawMarkers();
      toast(`${res.pet.name} foi publicado no mural.`, 4000);
      openDetail(res.pet);
    } catch (err) {
      toast(`Não consegui publicar: ${err.message}`, 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Publicar no mural';
    }
  });

  // ---------- Entrada ----------
  $('#btn-pets').addEventListener('click', openList);
  $('#btn-pets-setup').addEventListener('click', openList);

  /** Abre um anúncio direto (link compartilhado ?pet=ID). */
  async function openById(id) {
    try {
      const { pet } = await api(`/${encodeURIComponent(id)}`);
      await openDetail(pet);
    } catch (err) {
      toast(`Não encontrei esse anúncio: ${err.message}`, 5000);
    }
  }

  return { openList, openById, openForm };
}
