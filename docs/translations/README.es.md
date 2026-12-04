# Traducción del README de Godotwright

Esta es una traducción al español de la parte inicial del [README.md](../../README.md) en inglés, para la versión de
Godotwright **0.11.0**. El README en inglés sigue siendo la fuente de verdad.

Los agentes de código aprendieron Godot con años de tutoriales de Godot 3. Escriben `yield`, `export var` y
`KinematicBody2D`, inventan métodos y conectan señales a nodos que no están en la escena. Godotwright es el control entre
el agente y tu proyecto: la API real de Godot 4.7 sin conexión, una revisión con puntuación de cada script, ejecuciones de
Godot sin interfaz y ediciones seguras. Funciona desde archivos, así que no necesita un editor abierto, y funciona bien
junto a un servidor MCP que maneja el editor.

## Sin y con

| Tu agente... | Por su cuenta | Con Godotwright |
| --- | --- | --- |
| escribe GDScript | `yield`, `export var`, `KinematicBody2D`: hábitos de Godot 3 | cada línea marcada con la corrección de Godot 4; `migrate` reescribe la parte mecánica |
| llama a un método del motor | adivina un nombre de memoria | lo busca en la referencia de clases de Godot 4.7 incluida |
| usa un nodo que puede no estar | `get_node_or_null()` y luego `.position`: un fallo por null en ejecución | la revisión sigue el valor hasta su uso sin comprobación, y nombra los exports que ninguna escena asigna |
| deja atrás una función antigua, o escribe de memoria el nombre de un bus de audio o de una acción de entrada | una `_función` que nadie llama; un sonido que suena en Master porque el nombre del bus está mal; una tecla en dos acciones | la revisión encuentra código muerto, comprueba los nombres de bus contra el bus layout y audita el Input Map, todo desde los archivos |
| exporta para web o móvil | `OS.execute`, hilos y rutas de disco que funcionan en el editor y fallan en la compilación | comprobado contra `export_presets.cfg`, con los archivos que los filtros de exportación dejan fuera |
| renombra una señal o mueve un archivo | rompe las conexiones de la escena y los archivos `.uid` | `rename` cambia código, escenas, conexiones y archivos `.uid` juntos, primero sin aplicar los cambios |
| movió un script con `git mv` o un IDE | deja atrás el `.uid`; Godot le da un uid nuevo al archivo y las referencias por el antiguo no cargan | `uid sync` mueve el `.uid` al archivo que se movió y corrige las rutas; `uid check` hace fallar la CI o un hook de pre-commit |
| dice "funciona" | sin ejecutar nada | `check`, `test` y `play` lo ejecutan sin interfaz e informan `file:line` |
| oye "falla cuando pulso F5" | ve un registro vacío, dice que no hay errores y cambia las líneas equivocadas | `logs` lee el archivo de registro del propio juego: cada error con `file:line`, su cadena de llamadas y las lecciones que lo explican |
| escribe un shader | `hint_albedo`, `SCREEN_TEXTURE`, `ALBEDO` en un shader 2D | revisado contra las tablas de shaders de Godot 4.7 y compilado sin interfaz; `fix` renombra los nombres de Godot 3 |
| fusiona dos ramas que cambiaron la misma escena | un conflicto, o una fusión limpia de un archivo que Godot no puede cargar | un merge driver de git fusiona los nodos por ruta y las propiedades una a una, con los ids de recursos renumerados |
| oye "ayer funcionaba" | lee cuarenta diffs | `bisect` nombra el primer commit con el problema |
| da formato a un script | puede cambiar lo que hace el código | `format` solo cambia espacios en blanco; una comprobación compara los tokens antes y después |
| copia una escena o escribe un `.tscn` a mano | uids duplicados o inválidos, ediciones que Godot descarta al siguiente guardado | detectado solo desde los archivos; `fix` repara los uids entre archivos, con deshacer |
| dice que la compilación funciona | nunca la exporta | `export run` exporta sin interfaz, lee el `.pck`, lo comprueba contra lo que carga el juego y lo ejecuta; también paquetes de parche |
| cambia el HUD | no puede ver qué cambió | líneas base de capturas con diferencia de píxeles, en escenarios y en CI |
| necesita un modelo 3D | necesita Blender | `model build` crea un `.glb` limpio a partir de uno de los 65 tipos y luego lo analiza |
| abre un pull request | nadie revisa la parte de Godot | una GitHub Action publica un recibo: review, check y tests |

## Novedades de la 0.11.0

La lista completa está en el [registro de cambios](../../CHANGELOG.md) (en inglés). Todo esto funciona desde los
archivos, sin Godot:

- **Código muerto.** Una `_función` que nadie llama, un parámetro o una variable que nunca se lee y las sentencias
  después de un `return` (`quality/unused-private-function`, `quality/unused-parameter`,
  `quality/unreachable-code`). Los callbacks del motor, las sobrescrituras y los manejadores de señales no se
  marcan, y cada mensaje dice cuánta certeza tiene.
- **Input Map, buses de audio y animaciones.** Una acción que nada lee, una tecla en dos acciones de juego, un
  reproductor en un bus que el bus layout no tiene (suena en Master sin avisar) y una pista de animación cuyo nodo o
  propiedad no está en la escena.
- **Destinos de exportación e interfaz.** Leído de `export_presets.cfg`: `OS.execute`, hilos o rutas de disco en un
  proyecto con preset Web, y archivos que el juego carga pero los filtros de exportación dejan fuera. Cinco reglas de
  interfaz: un Control a pantalla completa que se queda con los clics, rutas de foco que no nombran ningún nodo,
  botones táctiles de menos de 44 x 44 píxeles, pantallas sin foco inicial para mando y texto con poco contraste.
- **Addons, GDExtension y multijugador.** Un plugin activado que no está en el proyecto, un `.gdextension` sin sus
  bibliotecas, y `rpc()` sobre una función sin `@rpc`, que Godot rechaza en ejecución.
- **Duplicados, complejidad y estilo, como consejo.** `quality/duplicate-code`,
  `quality/high-cognitive-complexity` y seis reglas de estilo. Las reglas de consejo aparecen como info y no restan
  puntos.
- **Documentación de la API desde tus comentarios `##`.** `godotwright docs` (`godot_docs`) muestra una tabla con la
  cobertura de documentación, una clase completa (`--class`) o solo lo que falta (`--undocumented`). Con esta
  herramienta el servidor MCP tiene 56; con `godot_explore` (en `main`, aún sin publicar) son 57.
- **Todas las reglas en una página.** La [referencia de reglas](../rules.md) (en inglés) lista las 160 reglas de la
  revisión por categoría, con su severidad por defecto y cómo corregir cada una. Gracias a @FLYING-SNUFALUF.
- **Seis prompts MCP** (`review-and-fix`, `safe-rename`, `port-godot3` y otros), que la mayoría de los clientes
  muestran como comandos de barra.
- **Un servidor que sigue respondiendo.** `godot_review` trabaja por tramos, las respuestas muy largas se cortan en
  una línea y dicen cómo pedir el resto, y una escritura que falla a medias se deshace por completo.

## Inicio rápido

**1. Revisa tu juego.** Nada que instalar:

```sh
npx -y godotwright review ~/games/my-game
```

Recibes una puntuación de 0 a 100 para api, performance, quality y structure, y cada hallazgo como
`res://player.gd:12: error [rule] message` con la corrección de Godot 4. No hace falta instalar Godot.

**2. Entrégalo a tu agente.** En Claude Code:

```text
/plugin install godotwright --marketplace laaielichter/Godotwright
```

**3. Pide algo.** Por ejemplo: *"Revisa el proyecto y arregla lo que encuentre Godotwright."* Cada archivo de Godot
que edita Claude ahora se revisa justo después de la edición, y sus errores vuelven directamente a Claude.

## Instalar en tu agente

| Cliente | Cómo |
| --- | --- |
| **Claude Code** | `/plugin install godotwright --marketplace laaielichter/Godotwright` (servidor MCP, hooks, once skills, ocho subagentes) |
| **Claude Desktop** | Descarga [`godotwright.mcpb`](https://github.com/laaielichter/Godotwright/releases/latest/download/godotwright.mcpb) y ábrelo |
| **Cursor** | [Añadir a Cursor](https://laaielichter.github.io/Godotwright/install.html#cursor) (un clic) |
| **VS Code** (Copilot) | [Instalar en VS Code](https://laaielichter.github.io/Godotwright/install.html#vscode) (un clic) |
| **Codex** | `codex mcp add godotwright -- npx -y godotwright mcp --tier premium` |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Godotwright` |
| **opencode** | [Añadir a `opencode.json`](https://laaielichter.github.io/Godotwright/install.html#opencode) |
| **Windsurf, Zed, otros** | [JSON para tu cliente](https://laaielichter.github.io/Godotwright/install.html#other) |

Ejecuta el agente desde la carpeta del proyecto de Godot, o pasa `--project <path>`. `--tier premium` da detalle
completo para modelos grandes; `--tier cheap` (el predeterminado) da salida breve e instrucciones paso a paso para los
pequeños. Requiere Node.js 22.12+.
