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

É um site estático, sem build e sem dependências (Leaflet vem em `vendor/`).

```bash
npm start          # ou: python3 -m http.server 8080
# abra http://localhost:8080
npm test           # testes da lógica de ruas/cobertura/rotas (Node 20+)
```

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
sw.js, manifest.webmanifest, icons/   PWA (instalável)
test/network.test.js  testes
```

## Créditos

Dados das ruas © colaboradores do [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL).
Mapa base © [CARTO](https://carto.com/attributions). Mapa interativo com [Leaflet](https://leafletjs.com) (BSD-2).
