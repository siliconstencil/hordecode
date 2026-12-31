<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">El agente de código con IA para trabajos que no caben en un solo turno.</p>
<p align="center">
  <a href="https://hordecode.com">Sitio web</a> |
  <a href="https://hordecode.com/docs/">Documentación</a> |
  <a href="CHANGELOG.md">Changelog</a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/hordecode"><img alt="npm" src="https://img.shields.io/npm/v/hordecode?style=flat-square" /></a>
  <a href="https://github.com/siliconstencil/hordecode/actions/workflows/fork-typecheck.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/siliconstencil/hordecode/fork-typecheck.yml?style=flat-square&branch=main" /></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.gr.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>
<p align="center">Esta es una traducción; el <a href="README.md">README</a> en inglés es la referencia.</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode pregunta antes de un git push"></p>

## ¿Qué es Hordecode?

Hordecode es una plataforma de código abierto para agentes de código con IA y se ejecuta en tu terminal. Dices lo que
quieres con palabras sencillas. Lee tu proyecto, modifica archivos, ejecuta comandos y pruebas, y te muestra cada paso.

Hordecode está hecho para el trabajo que rodea a una sola petición: el trabajo que lleva días, las decisiones que no se deben
olvidar, las partes que pueden avanzar en paralelo y las acciones que necesitan tu visto bueno. Un modelo de lenguaje empieza cada sesión
desde cero. Hordecode es la parte alrededor del modelo que recuerda, planifica, delega, revisa y pregunta.

Su nombre explica cómo funciona: una horda de agentes trabajando juntos, con un supervisor que lleva el control de todos.

| Lo que necesitas | Lo que Hordecode te da |
| --- | --- |
| Trabajo que dura días | Checkpoints, reconstrucción tras un contexto lleno, recuperación después de una parada o un fallo |
| Un agente que conoce tu proyecto | Memoria del proyecto, búsqueda en todas las sesiones anteriores, `/dream` y `/distill` |
| Varias cosas a la vez | Subagentes, sesiones hijas en su propio git worktree, una vista en vivo de todas |
| Trabajo hecho con un estándar | Pipelines de harness y research, workflows, `/goal`, `/contract` |
| Tareas que se repiten | Trabajos programados y bucles |
| Control | Preguntas de permiso, confianza del proyecto, un registro de tus respuestas |
| Costes claros | Límites de gasto, coste en vivo, medidores de uso de los proveedores |
| Tus propias herramientas | Más de 200 proveedores, modelos locales, servidores MCP, plugins, skills |

Úsalo para trabajos que se extienden por muchas sesiones o muchos agentes, y también para el cambio pequeño de por medio.

## Instalación

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Después abre la carpeta de tu proyecto e inícialo:

```bash
cd my-project
horde
```

En el primer inicio, escribe `/connect` y elige un proveedor: una clave de API, ChatGPT Plus/Pro, GitHub Copilot, un plan de OpenCode
o un modelo local. Hay más de 200 proveedores en el catálogo. Hordecode es gratis; solo pagas a tu proveedor de modelos.

## Qué puede hacer

### Trabajo largo

- **Checkpoints.** Mientras trabajas, Hordecode guarda el estado de la sesión: el objetivo, las decisiones, las reglas, los archivos y el siguiente paso.
- **Reconstrucción.** Cuando el contexto se llena, la sesión continúa desde el checkpoint. `/rebuild` lo hace cuando tú quieres.
- **Recuperación.** Después de un fallo, abre la sesión de nuevo y continúa; `/recover` retoma un turno interrumpido. Cuando una
  conexión se cae en medio de una respuesta, la respuesta sigue desde donde se quedó.
- **Objetivos y contratos.** `/goal` deja que el agente siga trabajando hasta que un modelo juez diga que el objetivo se cumplió. `/contract` acepta el
  trabajo solo cuando tus comandos de comprobación pasan.
- **Resumen al volver.** Si regresas después de una pausa, una nota corta te cuenta cómo están las cosas.

Más información: [continuidad en trabajos largos](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Memoria

- **Memoria del proyecto.** Di "recuerda que ..." y una sesión posterior lo sabrá. Las reglas y decisiones más importantes se
  cargan cuando inicia una sesión.
- **Búsqueda por palabra y por significado.** La búsqueda por palabra funciona al instante. La búsqueda por significado y un segundo paso de clasificación se ejecutan en tu propio
  ordenador; tú los activas cuando quieras.
- **Historial completo.** El agente puede encontrar las palabras exactas, los comandos y los resultados de sesiones anteriores.
- **Memoria que mejora.** `/dream` reúne notas dispersas. `/distill` convierte el trabajo que repites en skills, agentes o
  comandos.

La memoria se guarda como archivos Markdown simples en tu ordenador. Borrar una entrada siempre necesita tu confirmación.

Más información: [memoria y recuperación](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Una horda de agentes

- **Subagentes.** El agente principal encarga la investigación, la revisión o la implementación a subagentes y sigue trabajando. Hasta 8 se ejecutan al
  mismo tiempo por defecto, y un subagente puede tener sus propios ayudantes.
- **Cualquier modelo para cualquier agente.** Un modelo potente puede planificar mientras uno más barato o local se encarga de las partes sencillas.
- **Sesiones hijas.** Las tareas independientes se ejecutan como sesiones completas, cada una en su propio git worktree si lo quieres, y se fusionan cuando
  das tu aprobación.
- **Vista en vivo.** La barra lateral muestra cada agente, qué hace y cuánto tiempo lleva en marcha. Haz clic en uno para abrir su sesión.
- **Mensajes.** Los agentes y las sesiones se envían mensajes entre sí. Las ventanas de Hordecode en el mismo ordenador también pueden hacerlo, cuando
  lo activas.
- **Tablero de tareas compartido.** Las tareas siguen visibles para todos los agentes hasta que se cierran.
- **Advisor.** Un segundo modelo puede revisar trabajo delicado y añadir notas breves. Lo activas con `/advisor`.

Más información: [agentes y delegación](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipelines y automatización

- **Harness.** Un modo con 16 skills para construir con cuidado: lluvia de ideas, plan, prueba primero, depuración, revisión, verificación y más.
- **Research.** Un modo con nueve pasos, desde la pregunta hasta una decisión escrita. `/deep-research` envía a varios agentes a
  buscar y escribe un solo informe.
- **Workflows.** Scripts que ejecutan muchos agentes en un orden fijo, en paralelo o uno tras otro. Vienen cuatro incluidos y
  puedes escribir los tuyos. Un workflow que se interrumpió se puede reanudar.
- **Trabajos programados.** "Revisa el build cada día laborable a las 9." Los trabajos se ejecutan mientras Hordecode está abierto, y una ejecución perdida se recupera
  más tarde. Los comandos de shell que contienen necesitan tu aprobación.
- **Skills.** Se incluyen 23 skills, por ejemplo para archivos PDF y artículos científicos. Añade los tuyos con un solo archivo Markdown.

Más información: [pipelines y automatización](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skills](docs/FEATURE-REFERENCE.md#5-skills).

### Control y seguridad

- **Preguntas antes de acciones delicadas.** Borrar, cambiar tu sistema y publicar con comandos como `git push` o
  `npm publish` se preguntan cada vez, también en el modo automático.
- **Tres niveles.** `careful` pregunta antes de cada cambio, `normal` sigue tus reglas, `auto` trabaja por su cuenta y aun así pregunta
  por las acciones anteriores.
- **Confianza del proyecto.** Un proyecto que no conoces no puede ejecutar su propio código, relajar tus reglas ni enviar tus claves a otra
  dirección.
- **Un registro.** `/approvals` muestra qué se preguntó y qué respondiste, y permite retirar un permiso.
- **Ediciones seguras.** El agente debe leer un archivo antes de cambiarlo y detecta si alguien más lo modificó.
- **Más cuando lo necesites.** Se puede activar un sandbox de shell experimental para Linux y un registro de permisos a prueba de manipulaciones.

Más información: [advisor y protecciones](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [permisos, confianza y aprobaciones](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Coste

- **Coste en vivo.** La barra lateral muestra el coste, los tokens y el contexto, con todos los subagentes incluidos.
- **Límites de gasto.** Define un límite para una sesión con todos sus subagentes o para un día. Al llegar al límite, una sesión abierta te pregunta
  y el trabajo en segundo plano se detiene.
- **Medidores de uso.** En las suscripciones que lo informan, ves cuánto te queda de tu cuota y cuándo se reinicia.

Más información: [presupuesto y uso](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Tus datos

- **Todo en local.** Las sesiones y la memoria se quedan en una base de datos y en archivos en tu ordenador.
- **Bien organizado.** Las sesiones antiguas pasan a archivos mensuales comprimidos, con copias de seguridad verificadas, y se vuelven a abrir cuando las necesitas.
  Ajusta después de cuántos días con `db.cold_after_days`.
- **Trae tus sesiones.** Importa sesiones anteriores de Claude Code, Codex y opencode con `horde session import-claude`,
  `import-codex` y `import-opencode`.

Más información: [almacenamiento y archivos](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Primeros pasos

Escribe esto como mensajes normales:

| Di esto | Qué pasa |
| --- | --- |
| "Explícame este proyecto." | Lee el código y responde. |
| "Recuerda que este proyecto usa Bun." | Una sesión posterior lo sabrá. |
| "Revisa los cambios abiertos en segundo plano." | Un subagente trabaja en su propia sesión y te informa. |
| "Comprueba el build cada día laborable a las 9." | Se crea un trabajo programado; se ejecuta mientras Hordecode está abierto. |

Los comandos empiezan con `/`. Escribe `/` para verlos todos con una breve descripción. Estos son los primeros que conviene conocer:

| Para | Comandos |
| --- | --- |
| Trabajo largo | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agentes y trabajo en segundo plano | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Investigación y revisión | `/deep-research`, `/review`, `/diff` |
| Memoria | `/dream`, `/distill` |
| Control | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Qué hace cada uno: [Guía](docs/GUIDE.md#commands).

## Modos

Pulsa `Tab` para cambiar.

- **build**: el modo por defecto, para cambios directos.
- **plan**: observa y planifica sin cambiar tu código.
- **harness**: trabajo de construcción en pasos fijos: planificar, probar primero, implementar, revisar, verificar.
- **research**: preguntas que necesitan fuentes, pruebas y una decisión.

Dos modos experimentales están apagados hasta que los actives en la configuración; consulta la [referencia de funciones](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: se generan varias respuestas candidatas en cada paso, un juez elige una y solo esa se ejecuta. Usa más
  llamadas al modelo, así que cuesta más.
- **orchestrator**: entrega todo el trabajo a sesiones hijas y las coordina, incluso entre varios proyectos.

## Seguridad y privacidad

- Hordecode pregunta antes de borrar archivos, publicar algo o cambiar tu sistema, y un proyecto en el que no confías no puede relajar las reglas.
- Las sesiones y la memoria se guardan en tu ordenador. Lo que un modelo necesita para responder se envía al proveedor que elegiste.
- No hay telemetría del producto. [Cada conexión de red](docs/NETWORK.md) está listada, con cómo desactivarla.
- Las preguntas de permisos no son un sandbox. Para un aislamiento completo usa un contenedor o una máquina virtual; consulta
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode está en desarrollo activo (0.1.x). Haz una copia de seguridad de tu carpeta de datos antes de actualizar; `horde debug paths` muestra dónde está (`data`).

## Más información

- [Documentación](https://hordecode.com/docs/)
- [Guía](docs/GUIDE.md): cómo funciona todo, casos de uso, todas las herramientas, nuestras mediciones
- [Configuración](docs/CONFIGURATION.md) y [referencia de funciones](docs/FEATURE-REFERENCE.md)
- [Solución de problemas](https://hordecode.com/docs/troubleshooting/)
- [Limitaciones conocidas](CHANGELOG.md#known-limitations) y [política de seguridad](SECURITY.md)
- [Contribuir](CONTRIBUTING.md) y [hoja de ruta](ROADMAP.md)

## Origen y licencia

Hordecode está desarrollado y mantenido por [Silicon Stencil](https://siliconstencil.com) bajo la [licencia MIT](LICENSE).
Nació a partir de [opencode](https://github.com/anomalyco/opencode); su supervisor y su harness se basan en diseños de
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Hoy se desarrolla de forma independiente y no está afiliado ni
respaldado por ninguno de esos proyectos. Los archivos de configuración, plugins y servidores MCP de opencode que ya tienes siguen funcionando.

MiMo Code se publica bajo la licencia MIT junto con las [Use Restrictions](USE_RESTRICTIONS.md) de Xiaomi, que se aplican
a MiMo Code y a sus derivados; ese archivo se incluye sin cambios.

<!-- translated from README.md 6b581d71e468 -->
