# Mi Diario

Agregador de noticias personal y gratuito: recoge noticias de unos 50 medios fiables (117 feeds de España, EE. UU., internacional, ciencia, tecnología, economía y deportes), agrupa la misma historia contada por varios medios, la ordena según tus intereses y genera resúmenes con IA. Se usa como web o se instala como app (PWA).

👉 El análisis completo de viabilidad, costes y aspectos legales está en [`docs/estudio-viabilidad.md`](docs/estudio-viabilidad.md).

## Cómo funciona

```
Cron del Worker de Cloudflare → GitHub Actions (cada 30 min de 7 a 1 h, dos veces de madrugada; IA cada 2 h)
  └─ npm run ingest
       1. descarga los RSS de sources.json
       2. limpia, deduplica y calcula un embedding multilingüe por artículo (modelo local, sin API)
       3. clasifica en secciones/subsecciones (reglas + prototipos de embeddings para los casos dudosos)
       4. agrupa la misma noticia entre medios y entre español e inglés, y marca spoilers de la NBA
       5. Gemini (gratis; de reserva Groq y GitHub Models): un briefing por sección + resúmenes de sus noticias top
       6. escribe web/data/news.json (y los vectores de las noticias en web/data/vectors.json)
       7. añade las noticias al archivo semanal (web/data/weekly/: las más importantes de cada semana)
  └─ despliega en Cloudflare Workers: web/ (assets) + src/worker.js (API de sincronización, KV)

Navegador (web/)
  carga news.json → ordena con tu perfil (algoritmo que aprende de tus ❤️) → feeds
  (o, si lo eliges arriba de la lista, por más recientes o por nº de medios)
```

| Ruta | Qué es |
|---|---|
| `sources.json` | Medios y feeds, cada uno con su sección por defecto (añadir/quitar fuentes aquí). `offTopic`: carpetas de un diario deportivo que son noticias generales (`as.com/actualidad/…`) |
| `web/lib/taxonomy.js` | Secciones, subsecciones y palabras clave para clasificar |
| `web/lib/spoilers.js` | Detector de resultados de la NBA |
| `scripts/ingest/weekly.js` | Archivo semanal (el modo *Semana* de cada feed): los temas más importantes de cada semana, por sección y subsección; `backfill-weekly.js` lo rellena con ediciones anteriores |
| `scripts/ci/freshness.js` | Edad de la última edición (la usan *Actualizar noticias* y *Vigilar noticias*) |
| `src/worker.js` | Worker: sirve la web y guarda el perfil sincronizado (KV) |
| `scripts/ingest/` | Descarga, parseo, clasificación, agrupación y resúmenes IA (`jobs.js` decide qué noticias van a cada llamada; `embed.js`, los embeddings; `prototypes.js`, los prototipos de sección) |
| `scripts/eval/` | Pares de titulares reales etiquetados y `cluster-eval.js`, que mide la agrupación (`npm run eval:cluster`); `rank-eval.js`, que mide el orden personal con lectores simulados (`npm run eval:rank`) |
| `web/` | La web/PWA estática (sin build); `sw.js` la deja funcionar sin conexión con la última edición |
| `web/lib/rank.js` | Algoritmo de personalización (regresión logística online) |
| `web/lib/portada.js` | Qué noticias van en la Portada y en qué sitio |
| `web/lib/profile.js` | Perfil del usuario, migración y fusión al sincronizar |
| `web/lib/corrections.js` | Botón 🏷️ Sección: mover una noticia de sección (y las parecidas); se sincroniza y se puede copiar desde Ajustes para afinar el clasificador |
| `test/` | Tests (`npm test`; el workflow *CI* los pasa en cada PR) |

## Probar en local

Requiere Node 20+.

```bash
npm install
npm run ingest            # genera web/data/news.json
GEMINI_API_KEY=xxx npm run ingest   # igual, con resúmenes IA
npm run dev               # abre http://localhost:5173
npm test
npm run eval:cluster      # mide la agrupación con los pares etiquetados (compara los modelos)
```

La primera vez, `npm run ingest` descarga el modelo de embeddings (~130 MB) a `.cache/models`; los vectores ya calculados se guardan en `.cache/embeddings.json`. `ONNXRUNTIME_NODE_INSTALL=skip npm install` evita que `onnxruntime-node` baje ~300 MB de CUDA que aquí no se usan.

`npm run dev` sirve solo la web estática: sin el Worker no hay sincronización ni inicio de sesión. Para probarlo todo, `npx wrangler dev` (usa `web/` y `src/worker.js`, con un KV local; las invitaciones de prueba van en `.dev.vars` como `INVITES=yo:mi-codigo`).

## Ponerla en internet (gratis)

1. **Clave de IA (opcional):** crea una API key en [Google AI Studio](https://aistudio.google.com/apikey).
2. **Cloudflare:** en *My Profile → API Tokens → Create Token*, usa la plantilla **"Edit Cloudflare Workers"** y copia el token. Copia también tu **Account ID** (aparece en la página de *Workers & Pages*). El worker `mi-diario` se crea solo en el primer despliegue.
3. **En GitHub → Settings → Secrets and variables → Actions:**
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GEMINI_API_KEY` y, como IA de reserva, `GROQ_API_KEY` (gratis en [console.groq.com/keys](https://console.groq.com/keys)): si Gemini falla, los resúmenes se hacen con Groq
   - Variables (opcionales): `GEMINI_MODEL` (por defecto los alias `gemini-flash-latest` → `gemini-flash-lite-latest`) `GROQ_MODEL` (por defecto `openai/gpt-oss-120b` → `llama-3.3-70b-versatile`) y `GITHUB_MODELS_MODEL` (por defecto `openai/gpt-4.1-mini` → `openai/gpt-4o-mini`).
   - **GitHub Models** es la última reserva y no necesita clave: el workflow usa su propio `GITHUB_TOKEN` (permiso `models: read`). Para probarla, *Run workflow* con la IA `github`.
4. El workflow *Actualizar noticias* se ejecuta cada 30 min de 7:00 a 1:00 (hora de España, en verano) y dos veces de madrugada, en cada push a `main` y a mano desde *Actions → Actualizar noticias → Run workflow*. Quien lo lanza a su hora es el **cron del Worker** de Cloudflare (el de GitHub se retrasa horas o no llega a ejecutarse; queda de reserva y no hace nada si la edición tiene menos de 20 min). Para activarlo:
   - En GitHub, *Settings (de tu cuenta) → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token*: solo este repositorio, permiso **Actions: Read and write**, la caducidad que quieras.
   - En Cloudflare, *Workers & Pages → mi-diario → Settings → Variables and Secrets → Add*, tipo **Secret**, nombre `GITHUB_DISPATCH_TOKEN` y el token como valor. En una copia, cambia también `GITHUB_REPO` en `wrangler.jsonc` (y añade ahí `GITHUB_BRANCH` si tu rama principal no se llama `main`).
   - El Worker reintenta si GitHub falla (5xx o red) y deja en sus logs (*Workers & Pages → mi-diario → Logs*) cada lanzamiento y cada error. Un `GitHub dispatch 401/403/404` significa que el token caducó o perdió el permiso: crea otro y actualiza el secreto. Apunta la fecha de caducidad en tu calendario.
   - Sin ese secreto todo funciona igual, pero solo con el cron de GitHub. Los resúmenes IA se regeneran cada 2 h; en las ejecuciones intermedias entran noticias nuevas y se conservan los resúmenes anteriores. Con la web abierta, cada 10 min comprueba `data/meta.json` y, si hay edición nueva, muestra el botón "Hay noticias nuevas · Actualizar".
5. **Aviso al móvil si las noticias se paran (recomendado):** el propio Worker lo vigila, porque el cron de GitHub no es fiable (el workflow *Vigilar noticias* llegó a ejecutarse una vez en 6 horas). Instala la app gratuita **ntfy** en el móvil, suscríbete a un tema largo y difícil de adivinar (p. ej. `mi-diario-x7k2p9`) y en Cloudflare crea la variable de texto `NTFY_TOPIC` con ese nombre. Cada 30 min (de 7:17 a 22:47 UTC) el Worker lee `data/meta.json`; si la edición tiene más de 90 min te manda **un** aviso, y otro cuando vuelve a funcionar. Sin `NTFY_TOPIC` solo escribe el aviso en sus logs.

   Además, el workflow *Vigilar noticias* sigue abriendo un issue (por correo) si defines la variable `SITE_URL` en *Settings → Secrets and variables → Actions → Variables* (p. ej. `https://mi-diario.TU-SUBDOMINIO.workers.dev`), pero llega tarde o no llega si GitHub no lanza su cron. Con `SITE_URL`, el cron de reserva de *Actualizar noticias* también decide con esa fecha si hay algo que hacer, antes de instalar nada.
6. Abre la web en el móvil → menú del navegador → **"Añadir a pantalla de inicio" / "Instalar app"**.

### Solo para quien invites (inicio de sesión)

La web puede pedir un **código de invitación**: cada persona tiene el suyo, lo escribe una vez y queda dentro (la sesión dura más de un año en ese dispositivo). Cada código es una cuenta: sus gustos se guardan en la nube y le siguen a cualquier dispositivo donde entre.

1. En Cloudflare, *Workers & Pages → mi-diario → Settings → Variables and Secrets → Add*, tipo **Text** (para poder consultar los códigos ahí cuando quieras; si prefieres que no se vean, **Secret**), nombre `INVITES` y como valor un `nombre:código` por persona, separados por comas:
   ```
   jaime:sol-mesa-rio-47, ana:luna-pan-verde-12, pepe:tren-azul-casa-83
   ```
   Usa códigos largos e inventados (3-4 palabras y un número). Ponlo solo en Cloudflare, nunca en `wrangler.jsonc`: el repo es público y cualquiera vería los códigos. `keep_vars` en `wrangler.jsonc` hace que los despliegues no borren la variable.
2. Pásale a cada amigo la URL de la web y **su** código.
3. Para invitar a alguien, añade su `nombre:código`; para quitarle el acceso, borra su entrada (o cámbiale el código).

Sin `INVITES` la web está abierta a cualquiera, como antes. El workflow funciona igual en los dos casos: la edición anterior (de la que salen los resúmenes que se conservan) la guarda en la caché de Actions.

## Protección y seguridad del repo

- **CI** (`.github/workflows/ci.yml`): pasa `npm test` en cada pull request.
- **Regla para `main`** (`.github/rulesets/main.json`): en *Settings → Rules → Rulesets → New ruleset → Import a ruleset*, sube ese archivo. Exige que los cambios a `main` lleguen por PR con los *Tests* en verde y prohíbe borrarla o reescribir su historia. Como admin puedes saltártela en una emergencia (casilla *bypass* al fusionar).
- **Dependabot** (`.github/dependabot.yml`): PRs semanales para actualizar dependencias npm y actions. Activa también las alertas en *Settings → Code security → Dependabot alerts*.
- **CodeQL** (`.github/workflows/codeql.yml`): análisis de seguridad del código en cada PR y cada lunes; los avisos salen en *Security → Code scanning*.
- **Secretos:** en *Settings → Code security*, comprueba que *Secret scanning* y *Push protection* están activados: bloquean un push que lleve una clave de Gemini, Groq o Cloudflare.

## Hazte tu propia copia

1. En la página del repo pulsa **Use this template → Create a new repository** (o *Fork*). Puede ser privado o público.
2. **Base de datos de sincronización (KV):** el `id` de `wrangler.jsonc` es el de mi cuenta y en la tuya no existe. En Cloudflare ve a *Storage & Databases → KV → Create* (nombre, p. ej., `mi-diario-profiles`), copia su **ID** y sustitúyelo en `wrangler.jsonc` (se puede editar desde la web de GitHub con el lápiz ✏️).
3. Sigue los pasos de [Ponerla en internet](#ponerla-en-internet-gratis): tus propios secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GEMINI_API_KEY` (y `GROQ_API_KEY` si quieres) y, en Cloudflare, el secreto `GITHUB_DISPATCH_TOKEN` del cron del Worker, con `GITHUB_REPO` apuntando a tu repo en `wrangler.jsonc`.
4. En la pestaña **Actions** de tu repo, activa los workflows si GitHub lo pide y lanza *Actualizar noticias → Run workflow*. En los forks GitHub desactiva las ejecuciones programadas hasta que las activas a mano.
5. Para personalizarla: añade o quita medios en `sources.json` (`npm run feeds:check` dice cómo responde cada feed; en un pull request que toca las fuentes lo hace solo *Probar fuentes*, porque muchos medios no contestan igual a un PC que a GitHub) y ajusta secciones y palabras clave en `web/lib/taxonomy.js`.

## Agrupación con embeddings

Cada artículo (titular + extracto) se convierte en un vector con [`paraphrase-multilingual-MiniLM-L12-v2`](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2) (ONNX cuantizado, CPU, [transformers.js](https://huggingface.co/docs/transformers.js)). Dos artículos son la misma noticia si su similitud (coseno + nombres propios y cifras en común − marcadores distintos) supera 0,66, a menos de 36 h; la agrupación es jerárquica de enlace medio. Los nombres que salen en más del 2 % de los artículos (*Trump*, *Gobierno*, un día de la semana) cuentan como uno solo. Se eligió el modelo y el umbral midiendo con 338 pares reales etiquetados: el algoritmo anterior, por palabras, agrupaba el 8 % de las noticias repetidas; este, el 84 % con un 87 % de precisión, también entre español e inglés. Detalles y cifras en el [estudio de viabilidad](docs/estudio-viabilidad.md#21-agrupación-y-clasificación-con-embeddings-coste-0).

- Otro modelo: variable `EMBED_MODEL` (en GitHub, en *Settings → Secrets and variables → Actions → Variables*) (los candidatos y sus umbrales están en `scripts/ingest/embed.js`); `EMBED_MODEL=off` vuelve a la agrupación por palabras, que también se usa si el modelo no carga.
- El titular que encabeza una noticia es, por este orden: en español, que cuente la noticia (no una lista o un directo), el más parecido al conjunto de sus medios y el más reciente (`pickLead` en `cluster.js`).
- Si cambias el método, vuelve a medir con `npm run eval:cluster` (y añade pares a `scripts/eval/pairs.json` si ves errores).
- `web/data/vectors.json` guarda el vector de cada noticia (int8 en base64); la web lo usa para el *gusto por significado* de [Cómo aprende](#cómo-aprende).

## Secciones

Portada · Para ti · España (Política, Economía, Sociedad, Deportes, Cultura) · EE. UU. (Política, Economía, Sociedad, NBA, NFL, Deporte universitario) · Internacional (Europa, Latinoamérica, Oriente Medio, Asia y otros) · Ciencia (Física, Espacio, Vida y salud, Clima) · Tecnología (IA, Empresas y gadgets, Innovación) · Economía (Mercados, Empresas, Energía) · Deportes (Fútbol, Baloncesto, Tenis, Fútbol americano, Rugby, Béisbol, Deportes de invierno, Atletismo, Ciclismo, Resistencia, Motor, Combate, Deportes acuáticos, Otros).

Cada sección tiene su resumen IA arriba (y la NBA uno propio, sin resultados). Las rutas se pueden enlazar: `#/s/eeuu/nba`. Un resumen que cuenta otra noticia (su significado se aleja del titular) se descarta y se pide de nuevo.

## Portada

La web abre en la **Portada**: las noticias más importantes, iguales para cualquiera; *Para ti* (`#/parati`) es tu feed. El orden sale de cuántos medios cuentan cada noticia y de su edad: el doble de medios compensa unas 18 horas (`importance` en `web/lib/portada.js`). El deporte cuenta la mitad y no abre la página, no hay más de dos noticias del mismo campo entre las cinco primeras y las que solo están en inglés quedan más abajo. Tu perfil solo quita lo que no quieres ver (ocultas, silenciadas, secciones ocultas, posibles spoilers de la NBA) y ordena los bloques de las secciones.

*El día en un minuto* es la primera frase del resumen IA de las noticias de arriba, cada una enlazada a la suya. Pasar de largo por la Portada no enseña nada al algoritmo; abrir, guardar o dar me gusta, sí.

## Ahora / Semana

Arriba de cada feed (Portada, Para ti, cada sección y cada subsección) hay un interruptor **Ahora | Semana**. *Ahora* es el feed de siempre; *Semana* enseña los temas más importantes de la semana en ese mismo feed (de lunes a domingo, hora de España): las 20 primeras en Para ti y las 10 primeras de cada sección y subsección. Con ‹ › se pasa a semanas anteriores; se guardan las últimas 12. El modo se mantiene al cambiar de sección y la web siempre abre en *Ahora*.

- **Temas**: las noticias de un mismo asunto contadas en días distintos (la tregua, las reacciones, los primeros ataques) se juntan en una sola entrada, que enseña la más cubierta. Se juntan por sus embeddings y los nombres propios de sus titulares (al menos 2 en común, y uno que no salga en más del 2 % de las noticias de la semana), con el mismo enlace medio que la agrupación diaria pero con toda la semana de ventana y umbral 0,72 (`TOPIC_LINK` en `weekly.js`).
- **Qué artículos tiene cada noticia** lo decide la última edición: si una edición junta por error dos noticias, la siguiente las separa. Los artículos que ya no están en la edición (más de 48 h) se quedan con la noticia en la que estaban (`foldPool` en `weekly.js`).
- **Orden: Lo más importante | Para mí** (se recuerda en cada dispositivo). *Lo más importante* es el orden objetivo de abajo. *Para mí* pone siempre primero los 3 temas más grandes de la semana (de lo que no hayas filtrado, `WEEK_TOP`) y después elige entre todos los demás temas que la semana publicó en ese feed (no solo su top) con tu interés, el mismo que en *Ahora* (secciones de Ajustes, lo aprendido de tus me gusta, palabras y medios), más 2 puntos por cada vez que se dobla la importancia del tema (`WEEK_IMPORTANCE` en `web/lib/rank.js`): un tema de una sección que te encanta entra con un tercio de la cobertura de los generales, y uno ocho veces más grande sigue por encima. Mantiene variedad de secciones, como el feed.
- **Lo que te perdiste**: en la semana en curso y la anterior, *No abiertos* deja solo los temas de los que no abriste, ni marcaste con me gusta ni guardaste ninguna noticia (en *Ahora* o en *Semana*), con su puesto de siempre. Las noticias abiertas se recuerdan dos semanas, por eso no sale en semanas más antiguas.
- **Comparar con la semana anterior**: un tema que sigue de la semana pasada lo dice ("↩ Viene de la semana pasada", con cuántos medios tuvo entonces) y lleva a ella; arriba, cuántos temas son nuevos y cuántos siguen. Dos temas de semanas seguidas son el mismo cuando lo serían en una misma semana: el enlace medio entre todas sus noticias llega al umbral de los temas.
- **Importancia** = medios distintos que cubrieron el tema en toda la semana + ¼ por cada día de más que un medio volvió a él (un tema que sigue en portada varios días gana a uno de un día con los mismos medios); a igualdad, en cuántos idiomas se contó. No se personaliza el orden, pero sí se quitan las noticias ocultas, los medios silenciados, las palabras silenciadas y los idiomas que no lees.
  - Los **medios especializados** (todos sus feeds de deporte, de ciencia o de tecnología: Marca, ESPN, Nature, Xataka…) cuentan **la mitad**: que los cubran dice que el tema importa en su campo; que lo cubra un diario generalista, que importa a secas. El número de medios que se enseña no cambia. Para fijar el peso de un medio a mano, pon `"weight"` en cualquiera de sus feeds de `sources.json` (p. ej. `"weight": 0.5`; Muy Interesante no tiene sección y lo lleva así).
  - Los **temas blandos** (memes y lo que se hace viral, famosos y bodas, chollos y ofertas, lotería) puntúan un 40 % menos. Se detectan por palabras de sus titulares (`SOFT` en `weekly.js`), así que se escapa lo que no las usa (un famoso detenido, por ejemplo).
  - Las **piezas de servicio** ("A qué hora es… y dónde ver", directos, "Así te hemos contado", galerías de fotos) nunca encabezan un tema: si hay otro titular, se enseña ese (`scripts/ingest/headlines.js`; tampoco encabezan las listas, los perfiles ni los "qué se sabe").
- Cada noticia cuenta en la semana en que salió su primer artículo; la semana en curso se va completando con cada edición. Se conserva su resumen IA y los spoilers de la NBA siguen tapados.
- **Resumen IA de la semana** arriba de Para ti, de cada sección y de la NBA (sin resultados): mientras la semana está abierta se rehace una vez al día (provisional); el martes, cuando ya no cambia, se genera el definitivo y se queda fijo. Son 9 llamadas a la IA al día, en una sola ejecución.
- Se guarda en `web/data/weekly/`: `index.json`, un archivo por semana (lo que ve la web) y su *pool* (`<semana>.pool.json`: cada noticia candidata con los medios que la cubrieron cada día, sus enlaces, sus nombres propios y su vector; la web se reconstruye a partir de él en cada ejecución y no se publica, por `web/.assetsignore`). Cada 30 min, en la caché de Actions, como la edición anterior; y una vez al día, en la rama **`datos`** del repo (`scripts/ci/datos.sh`), que es la copia permanente: si la caché se pierde, las semanas se recuperan de ahí. Esa rama solo tiene los JSON, sin historia común con `main`; la escribe el propio workflow (por eso tiene permiso `contents: write`; la regla de `main` sigue protegiéndola). Como el repo es público, esa rama también lo es: solo contiene titulares, enlaces y resúmenes de noticias.
- Como cada edición solo cubre 48 h, el archivo solo conoce los días desde que existe. Para rellenar los anteriores (o si su caché se pierde), lanza a mano *Actions → Rellenar archivo semanal → Run workflow*: recupera las ediciones que cada ejecución dejó en la caché de Actions (GitHub borra las que llevan 7 días sin usarse) y las añade al archivo; la siguiente actualización lo publica. En local: `node scripts/ingest/backfill-weekly.js ruta/a/*/news.json`.

## Buscar, seguir temas y la página de cada noticia

- **Página de noticia** (`#/n/<id>`; en Semana, `#/n/<semana>/<id>`): se abre desde «y 5 más» o desde el menú «···». Tiene el resumen, cómo lo titula cada medio por orden de publicación y otras noticias del mismo asunto (por significado; en Semana, por los nombres que comparten). El titular de las tarjetas sigue abriendo el medio. Al volver atrás, el feed está donde lo dejaste.
- **Buscar** (`#/buscar/<palabras>`, la lupa): en la edición y en los temas de las 12 semanas guardadas, que se descargan al hacer la primera búsqueda (unos 1,5 MB). Tienen que estar todas las palabras, sin importar tildes. Primero salen las que las llevan en el titular y, entre ellas, las más nuevas.
- **Seguir un tema** (botón «Seguir» en la búsqueda y en la página de noticia): aparece la pestaña *Siguiendo* con lo que ha salido de cada tema y qué es nuevo desde tu última visita. Hasta 30 temas; viajan entre dispositivos como el resto del perfil.

## Cómo aprende

- **❤️ Me gusta**, **Guardar** y **abrir** una noticia son señales positivas; **👎** y **Ocultar**, negativas. Una noticia que lees en pantalla (1,5 s bien a la vista) y dejas atrás al bajar sin abrirla es un "no" muy suave (una vigésima parte de un 👎); sin estas señales el modelo solo oía "sí" y acababa viendo interesante casi todo. Si una noticia te aparece arriba en 3 visitas distintas y nunca la abres, cuenta además como un "no" suave para su sección y medio.
- Cada noticia se describe con rasgos: sección y subsección, medio, palabras y pares de palabras del titular y nombres propios ("Golden State", "CERN"). Un modelo de **regresión logística online** ajusta el peso de cada rasgo con cada señal; lo aprendido se va olvidando un 3 % al día.
- **Gusto por significado:** con cada señal también se suma (o se resta un poco) el vector de la noticia (sus embeddings, `vectors.json`). Las noticias cercanas en significado a lo que te gusta suben hasta 6 puntos aunque no compartan palabras ("Kremlin" después de leer sobre Ucrania, en español o en inglés). Empieza a contar a partir de 3 señales positivas.
- Orden final = tu preferencia por la sección (Ajustes) + lo aprendido + nº de medios que la cubren + frescura (un punto menos cada 8 h; cada 16 h en Ciencia y Tecnología, donde lo de ayer sigue valiendo). Para que haya variedad, restan puntos las noticias de la misma sección que las cinco anteriores y las que cuentan casi lo mismo que una de las ocho anteriores. En Para ti, 1 de cada 10 noticias "para descubrir": de las cubiertas por al menos 2 medios, de la mitad que menos espera que te guste.
- `npm run eval:rank -- <semanas>.pool.json…` mide el orden con lectores simulados sobre semanas reales del archivo (rama `datos`): de lo que cada lector abriría y cabe en 10 tarjetas, cuánto está en el top 10. Los pesos de diciembre de 2026 se eligieron con las semanas 50-52 (de 48 % a 61 % de media en 9 lectores) y se comprobaron en otras que no se usaron para elegirlos: 46-48 (de 46 % a 55 %) y 43-45 (de 49 % a 59 %). Quien ya iba bien servido (lo más cubierto, los deportes) se queda igual o pierde hasta cinco puntos.
- Cada tarjeta dice por qué te la enseña (♥ NBA · Física) y en Ajustes puedes ver y olvidar lo aprendido.

## Sin spoilers de la NBA

Las noticias de la NBA con marcadores, "X gana a Y", estadísticas de partido o eliminatorias aparecen tapadas ("Posible spoiler · Mostrar") en todos los feeds. Nunca se envían a la IA, y el resumen de la NBA tiene prohibido dar resultados (con un filtro posterior). Se puede desactivar o añadir palabras en Ajustes.

## Sincronizar móvil y PC

Con inicio de sesión no hace falta nada: entra con tu código en cada dispositivo. Sin él: Ajustes → *Sincronizar dispositivos* → *Activar* y abre el enlace en el otro dispositivo. El perfil se guarda en Cloudflare KV (gratis) bajo un código aleatorio de 128 bits; se sube solo cuando cambia, como mucho cada 15 s (el plan gratuito de KV admite 1.000 escrituras al día), y se descarga al abrir la web. El perfil también se puede exportar/importar como archivo.
