# 🐾 Busca Pet

App web (feito para celular) que ajuda a procurar um animal perdido: você inicia uma busca,
anda pelo bairro e o app vai **marcando as ruas por onde você já passou**, mostrando
**as que ainda faltam** e sugerindo **a próxima rua nova mais próxima**, para não repetir caminho.

![Mapa da busca](docs/screenshot-mapa.png)

## Como funciona

1. **Nova busca**: dê o nome do animal, escolha o tamanho da área (raio de 300 m a 2 km) e toque
   no mapa onde ele sumiu (ou use sua localização).
2. O app baixa as ruas da área no **OpenStreetMap** (Overpass API) e as divide em trechos de ~25 m.
3. Toque em **▶ Rastrear** e ande. Cada trecho cujo meio fique a até 25 m do seu trajeto vira
   **verde** (procurado); o que falta fica **vermelho**.
4. A caixa roxa mostra a **próxima rua não procurada** e uma linha tracejada com o caminho até ela
   (o trecho pendente mais próximo andando pelas ruas, não em linha reta).
5. **Ruas que faltam** lista cada rua com quanto falta e a distância até você; toque numa para vê-la no mapa.

### Procurar em equipe 👥

Toque em **👥**, digite seu nome e **crie o link da busca**. Mande o link (WhatsApp etc.) para quem
vai ajudar. Quem abre o link digita o nome e entra na mesma busca:

- todo mundo vê **onde cada pessoa está** (bolinha com o nome) e o **trajeto** de cada uma, na cor dela;
- uma rua percorrida por qualquer pessoa fica **verde para todos** em poucos segundos;
- a sugestão de próxima rua **evita ruas ao lado de outra pessoa**, para o grupo se espalhar;
- sem internet, o app continua marcando e envia tudo quando a conexão volta.

Isso usa o servidor em `server/` (veja *Rodar*).

![Busca em equipe](docs/screenshot-dupla.png)

### Pets perdidos 🐾

O botão **🐾** (no mapa) abre um mural público dos animais perdidos num raio de 50 km:

- cada anúncio tem foto, descrição, contato (opcional) e **o ponto onde o animal foi visto por último**,
  que aparece no mapa com a foto dele;
- qualquer pessoa pode tocar em **"Vi este animal"** e marcar onde o viu (pelo GPS ou no mapa): o ponto
  "visto por último" é atualizado e o histórico de avistamentos aparece no anúncio e no mapa;
- quem cadastrou (no mesmo aparelho) pode marcar **"Ele foi encontrado!"**, e o anúncio sai do mural;
- o anúncio pode ser compartilhado por link e, se o dono tiver uma busca em equipe, traz o botão
  "Ajudar na busca".

![Mural de pets perdidos](docs/screenshot-pets-lista.png)

Outras opções (botão **⋯**):

- **Raio de visão** (15 / 25 / 40 m): quanto ao redor do seu trajeto conta como procurado.
- **Marcar manualmente**: toque (ou toque e segure, no modo simulação) numa rua para marcá-la como
  procurada ou pendente — útil quando outra pessoa procurou ali ou o GPS falhou.
- **Ampliar área (+500 m)**: baixa mais ruas mantendo o que já foi procurado.
- **Modo simulação**: toque no mapa para "andar" até o ponto — para testar no computador.
- **Finalizar busca**: apaga o registro deste aparelho.

A busca fica salva no navegador (`localStorage`): fechar ou recarregar a página não perde nada.

### Filtros de GPS

- Leituras com precisão pior que 35 m são ignoradas (aparece "Sinal fraco").
- Saltos acima de 20 m/s são tratados como erro de GPS.
- Entre dois pontos próximos (≤ 150 m) o trajeto é interpolado; saltos maiores ou pausas acima de
  2 minutos não "pintam" as ruas do meio.

## Rodar

Sem build e sem dependências (Leaflet vem em `vendor/`). Precisa de Node 20+.

```bash
npm start          # servidor (app + busca em equipe) em http://localhost:8787
npm test           # testes da lógica de ruas/cobertura/rotas
```

O servidor (`server/server.js`) serve o app e a API da busca em equipe. Variáveis:
`PORT` (padrão 8787) e `DATA_DIR` (onde salva as buscas, padrão `data/`; num servidor, use um
volume persistente). Buscas sem atividade por 3 semanas são apagadas; anúncios saem do mural após 4 meses sem novidades.

O app também funciona como site estático (ex.: GitHub Pages) para busca individual; para a busca em
equipe ele chama o servidor configurado em `js/config.js`.

**No celular**, a localização só funciona em **HTTPS**. Publique a pasta em qualquer hospedagem
estática (GitHub Pages, Netlify, Cloudflare Pages, Railway…) e abra pelo link. No celular, use
"Adicionar à tela inicial" para abrir como app.

### Limitação importante

Navegadores **param o GPS quando a tela apaga ou o app vai para segundo plano**. O app pede para
manter a tela ligada durante o rastreamento (Wake Lock), mas o ideal é deixá-lo aberto na tela.
Rastreamento em segundo plano exigiria um app nativo (ex.: empacotar com Capacitor).

## Estrutura

```
index.html            interface
css/style.css
js/app.js             mapa, GPS, telas, lista
js/network.js         malha de ruas: trechos, índice espacial, cobertura, rota (Dijkstra), resumo por rua
js/osm.js             consulta e leitura do Overpass/OpenStreetMap
js/geo.js             distâncias e projeção local
js/storage.js         salvar/retomar a busca
js/share.js           cliente da busca em equipe (envio em lotes + tempo real)
js/config.js          endereço do servidor da busca em equipe
js/pets.js            mural de pets perdidos
server/server.js      servidor: API, tempo real (Server-Sent Events) e arquivos do app
server/pets.js        API do mural (cadastro, fotos, avistamentos, encontrado)
sw.js, manifest.webmanifest, icons/   PWA (instalável)
test/network.test.js  testes
```

## Créditos

Dados das ruas © colaboradores do [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL).
Mapa interativo com [Leaflet](https://leafletjs.com) (BSD-2).
