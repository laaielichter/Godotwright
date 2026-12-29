# Godotwright en français

Traduction de la première partie du [README original](../../README.md) pour la version **0.19.0** de Godotwright.
En cas de différence, la version anglaise fait référence.

Godotwright permet aux assistants de programmation de consulter la documentation de Godot 4 hors ligne,
d’analyser les scripts GDScript, de déboguer un jeu et d’en mesurer les performances sans ouvrir l’éditeur.
Ils peuvent aussi lancer des tests et simuler des parties sans interface graphique, fusionner des scènes avec Git
et créer des modèles 3D à partir de code.

Godotwright fonctionne avec les clients MCP et les assistants qui ont accès à un terminal. Le logiciel est libre et gratuit.
Il ne nécessite ni compte, ni clé d’API, ni extension pour l’éditeur.

Les assistants ont appris à utiliser Godot à partir de nombreux tutoriels écrits pour Godot 3. Ils emploient encore
`yield`, `export var` et `KinematicBody2D`, inventent des méthodes ou connectent des signaux à des nœuds absents de la
scène. Godotwright vérifie leurs modifications en s’appuyant sur la documentation officielle de votre version de Godot.

## Comprendre l’origine d’une erreur

Quand une variable vaut `null`, un assistant ajoute souvent un `print()`, lance le jeu, lit le résultat puis retire
le `print()`. La commande `godotwright debug` lance le jeu avec le débogueur de Godot, sans ouvrir l’éditeur.
Elle affiche la valeur des variables à l’endroit de l’erreur et dans les fonctions appelantes.

```text
$ npx -y godotwright debug
error res://hero.gd:25 in aim(), frame 44: Attempt to call function 'look_at' in base 'null instance' on a null instance.
  25 | weapon.look_at(Vector2.ZERO)
  here: weapon is null
  called from res://hero.gd:21 in attack(): weapon = null
```

Cet exemple provient du [projet de test](../../test/fixtures/debug). Pour utiliser les points d’arrêt,
les conditions et l’exécution pas à pas, consultez la [documentation de `debug`](../reference.md#debug-breakpoints-stepping-and-variables).

## Votre version de Godot, de 4.0 à 4.8

Godotwright inclut la documentation des classes des neuf versions de Godot, de la 4.0 à la 4.8.
Il vérifie chaque projet en fonction de la version indiquée dans `project.godot`. Par exemple, si vous utilisez
`Trail3D` dans un projet Godot 4.7, il signale « New in Godot 4.8 ». Il repère aussi l’emploi d’un dictionnaire typé
`Dictionary[K, V]` dans un projet 4.3. L’outil `godot_api` renvoie la signature qui correspond à votre version.

Pour préparer une mise à niveau, `godotwright review --target 4.8` repère les incompatibilités et
`godotwright api changes:4.7..4.8` répertorie les nouveautés. Les tests d’intégration s’exécutent sous Linux avec
Godot 4.7.2 et 4.8. [Comment Godotwright vérifie la compatibilité](../reference.md#the-api-of-your-godot-version)

## Configurer votre assistant

Il vous faut Node.js 22.12 ou une version ultérieure. Depuis la version 0.19.0, une seule commande suffit pour
configurer vos assistants dans le dossier du projet Godot. Sans `--write`, elle affiche les changements proposés
sans les appliquer.

```sh
npx -y godotwright setup --write
```

Vous pouvez aussi configurer chaque client séparément.

| Client | Installation |
| --- | --- |
| **Claude Code** | `/plugin install godotwright --marketplace laaielichter/Godotwright` (serveur MCP, hooks, onze compétences et huit sous-agents) |
| **Claude Desktop** | Téléchargez [`godotwright.mcpb`](https://github.com/laaielichter/Godotwright/releases/latest/download/godotwright.mcpb) et ouvrez le fichier. |
| **Cursor** | [Ajouter à Cursor](https://laaielichter.github.io/Godotwright/install.html#cursor) |
| **VS Code** (Copilot) | [Installer dans VS Code](https://laaielichter.github.io/Godotwright/install.html#vscode) |
| **Codex** | `codex mcp add godotwright -- npx -y godotwright mcp --tier premium` |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Godotwright` |
| **opencode** | [Ajouter à `opencode.json`](https://laaielichter.github.io/Godotwright/install.html#opencode) |
| **Windsurf, Zed et autres** | [Configuration JSON](https://laaielichter.github.io/Godotwright/install.html#other) |
| **Tout client MCP** (stdio) | `npx -y godotwright mcp` |

Lancez l’assistant depuis le dossier du projet Godot ou indiquez son chemin avec `--project <path>`.
L’option `--tier premium` fournit des résultats détaillés aux grands modèles. Le mode par défaut, `--tier cheap`,
donne aux modèles plus petits des réponses courtes et des instructions étape par étape.

## Démarrage rapide

**1. Analysez votre jeu.** Vous pouvez lancer cette commande sans installer Godot.

```sh
npx -y godotwright review ~/games/my-game
```

Vous obtenez une note sur 100 pour l’utilisation de l’API, les performances, la qualité du code et sa structure.
Chaque problème est signalé sous la forme `res://player.gd:12: error [rule] message`, avec la correction à apporter
pour Godot 4. Retrouvez l’identifiant de la règle dans le [guide des règles d’analyse](../rules.md) pour connaître
son niveau de gravité par défaut et la solution recommandée.

**2. Configurez votre assistant.** Choisissez votre client dans le tableau ci-dessus. Pour Claude Code, utilisez
la commande suivante.

```text
/plugin install godotwright --marketplace laaielichter/Godotwright
```

Si votre version de Claude Code est antérieure à la 2.1.275, exécutez d’abord
`/plugin marketplace add laaielichter/Godotwright`, puis `/plugin install godotwright@godotwright`.

**3. Faites une première demande.** Essayez « Analyse le projet et corrige les problèmes signalés par
Godotwright. » Dès que Claude modifie un fichier Godot, Godotwright l’analyse et lui transmet les erreurs.

Voici deux exemples d’utilisation au quotidien.

- **Fusionner des scènes.** Sur deux branches différentes, deux personnes ajoutent chacune un nœud à la même
  scène. Git peut signaler un conflit ou produire un fichier que Godot ne sait plus ouvrir. La commande
  `godotwright merge --install` installe un pilote de fusion Git qui tient compte de la structure des fichiers
  `.tscn`, `.tres` et `project.godot`. Dans cet exemple, `git merge` peut alors fusionner les ajouts automatiquement.
- **Retrouver le commit à l’origine d’un problème.** La commande `godotwright bisect` analyse des versions successives
  du projet en réduisant de moitié la plage de commits à chaque étape, sans toucher à vos fichiers de travail.

Godotwright travaille directement sur les fichiers. Même sans Godot, vous pouvez modifier les scènes, les TileMaps
et les animations, mettre en forme le GDScript, vérifier le code C# et calculer des métriques, y compris en
intégration continue. Si vous souhaitez aussi interagir avec l’éditeur ouvert, l’extension facultative
`godot_editor` peut cohabiter avec un serveur MCP qui pilote l’éditeur.

## Sans et avec Godotwright

| Tâche de l’assistant | Sans Godotwright | Avec Godotwright |
| --- | --- | --- |
| Écrire du GDScript | Il reprend des habitudes de Godot 3 comme `yield`, `export var` et `KinematicBody2D`. | L’analyse indique les lignes à corriger pour Godot 4. La commande `migrate` automatise les remplacements simples. |
| Appeler une méthode du moteur | Il essaie de se souvenir de son nom. | Il consulte la documentation des classes fournie avec Godotwright. |
| Utiliser un nœud qui peut être absent | Il lit `.position` après un appel à `get_node_or_null()`. Si le nœud manque, le jeu plante. | L’analyse indique où le code utilise le nœud sans vérifier sa présence. Elle repère aussi les variables exportées qu’aucune scène ne renseigne. |
| Repérer le code inutilisé et vérifier les réglages audio et les commandes | Une fonction `_function` reste inutilisée, un son passe par le bus Master à cause d’une faute de frappe ou une touche déclenche deux actions. | À partir des seuls fichiers, l’analyse repère le code mort, vérifie les noms des bus audio et contrôle les affectations dans l’Input Map. |
| Préparer une version web ou mobile | Des appels à `OS.execute`, des threads ou des chemins locaux fonctionnent dans l’éditeur mais échouent après l’export. | Godotwright vérifie la compatibilité avec les cibles de `export_presets.cfg` et repère les fichiers exclus par les filtres d’export. |
| Renommer un signal ou déplacer un fichier | Les connexions de la scène ou les fichiers `.uid` ne correspondent plus. | La commande `rename` affiche un aperçu, puis met à jour le code, les scènes, les connexions et les fichiers `.uid` ensemble. |
| Déplacer un script avec `git mv` ou un IDE | Le fichier `.uid` reste à l’ancien emplacement. Godot attribue un nouvel identifiant au script et les anciennes références ne fonctionnent plus. | La commande `uid sync` déplace le fichier `.uid` et corrige les chemins. La commande `uid check` peut bloquer le commit ou faire échouer l’intégration continue. |
| Vérifier que le jeu fonctionne | Il affirme que tout marche sans lancer le jeu. | Les commandes `check`, `test` et `play` s’exécutent sans interface graphique et signalent les erreurs au format `file:line`. |
| Tester une fonctionnalité qu’il vient d’écrire | Il teste uniquement le parcours qu’il avait en tête. Le code et le test peuvent partager la même erreur. | La commande `explore` simule des séquences reproductibles de touches et de clics. Pour chaque erreur, plantage, blocage ou assertion non vérifiée, elle fournit la séquence minimale qui reproduit le problème. |
| Retrouver la valeur d’une variable | Il ajoute un `print()`, lance le jeu, lit la sortie puis retire le `print()`. | La commande `debug` s’arrête à la ligne choisie ou au moment de l’erreur et affiche les variables de la fonction et des fonctions appelantes, sans modifier le code. |
| Diagnostiquer un problème au lancement avec F5 | Il consulte un journal vide et modifie les mauvaises lignes. | La commande `logs` lit le journal du jeu et affiche chaque erreur avec son emplacement `file:line`, la pile d’appels et les pistes de résolution tirées des erreurs précédentes. |
| Écrire un shader | Il utilise `hint_albedo`, `SCREEN_TEXTURE` ou encore `ALBEDO` dans un shader 2D. | Godotwright vérifie le shader à partir des tables de Godot et le compile sans interface graphique. La commande `fix` remplace les anciens noms de Godot 3. |
| Fusionner deux branches qui modifient la même scène | Git signale un conflit ou produit un fichier que Godot ne peut pas charger. | Le pilote de fusion identifie les nœuds par leur chemin, fusionne les propriétés une à une et renumérote les ressources. |
| Comprendre pourquoi le jeu fonctionnait hier | Il passe en revue les changements de dizaines de commits. | La commande `bisect` identifie le premier commit qui présente le problème. |
| Réorganiser une scène | Il modifie le fichier `.tscn` à la main et oublie un chemin. | La commande `scene` renomme, déplace et duplique les nœuds en tenant compte des enfants, des connexions et des NodePaths. |
| Mettre en forme un script | Il risque de modifier le comportement du code. | La commande `format` ne modifie que les espaces, les tabulations et les retours à la ligne. Elle compare les unités lexicales avant et après la modification. |
| Travailler sur un projet C# | Il découvre à la compilation qu’il manque le mot-clé `partial` sur une classe. | Godotwright détecte cet oubli, vérifie les connexions aux méthodes C#, indique le fichier et la ligne pour les erreurs de `dotnet build` et délègue les renommages au serveur de langage C#. |
| Copier une scène ou écrire un fichier `.tscn` à la main | Des identifiants sont dupliqués ou invalides. Godot perd certaines modifications à l’enregistrement suivant. | Godotwright détecte ces problèmes dans les fichiers. La commande `fix` répare les identifiants dans tous les fichiers concernés et permet d’annuler la correction. |
| Vérifier la version exportée du jeu | Il annonce que le jeu fonctionne sans l’avoir exporté. | La commande `export run` exporte le jeu sans interface graphique, compare le contenu du fichier `.pck` aux ressources que le jeu charge, puis lance le jeu. Elle gère aussi les correctifs. |
| Modifier l’interface de jeu | Il ne voit pas ce qui a changé à l’écran. | Godotwright compare les captures d’écran aux images de référence, pixel par pixel, dans les scénarios de test et en intégration continue. |
| Créer un modèle 3D | Il lui faut Blender. | La commande `model build` génère un fichier `.glb` à partir de l’un des 65 types de modèles, puis en vérifie la qualité. |
| Ouvrir une pull request | Personne ne vérifie le projet dans Godot. | Une action GitHub publie les résultats de l’analyse du code, des vérifications et des tests. |
| Identifier les dépendances d’une scène | Il ouvre les fichiers `.tscn` un par un. | La commande `deps graph` représente les ressources chargées dans un diagramme Mermaid que GitHub affiche directement. |
| Chercher pourquoi le jeu ralentit | Il soupçonne les appels de rendu ou les ombres. | La compétence `perf` mesure le temps de calcul de chaque image, identifie les fonctions GDScript les plus coûteuses et confie l’analyse du rendu à [Game Optimizer](https://github.com/laaielichter/godotwright-gameoptimizer). |

[Découvrir toutes les fonctionnalités dans le README en anglais](../../README.md#what-it-does)
