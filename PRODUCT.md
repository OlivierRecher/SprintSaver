# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Sans framework, choix de l'utilisateur : HTML rendu côté serveur en TypeScript par le CLI (`sprintsaver ui`), une feuille de style et un petit script client de rafraîchissement. Aucune dépendance ni build en plus de `tsc`. Le reste de SprintSaver est un CLI Node (TypeScript strict, ESM).

## Users

Le développeur qui fait tourner SprintSaver sur son poste (« l'utilisateur de l'outil » : les MR lui sont assignées, ses commandes `/saver` sont écoutées). Il délègue des tickets GitLab en posant `auto::ready`, puis travaille à autre chose pendant que `watch` tourne dans un terminal. Il veut savoir d'un coup d'œil où en est le ticket en cours, si quelque chose l'attend (blocage, plan à valider), et ce qui arrive ensuite, sans lire le journal ni ouvrir GitLab. *(Déduit du dépôt et de la demande.)*

## Product Purpose

SprintSaver prend en charge les tickets GitLab étiquetés `auto::ready` et livre une merge request Ready, assignée à l'utilisateur : tests qui prouvent les cases à cocher du ticket, code, boucles de tests, de review et de CI, rédaction de la MR. L'interface de suivi rend cet avancement visible : ticket en cours en direct, blocages à débloquer, file d'attente GitLab, livraisons récentes. Réussite : l'utilisateur ouvre la page, comprend en quelques secondes si tout va bien ou ce qu'on attend de lui, et agit en un clic.

## Positioning

Du code déterministe (statuts, boucles, plafonds, git, GitLab) pilote des sessions Claude, une par phase, guidées par des skills. Les preuves passent par des tests écrits avant le code. Le pilotage se fait depuis GitLab par des commandes `/saver` en commentaire : l'interface n'invente pas de second canal, ses actions postent ces mêmes commandes sur le ticket.

## Operating Context

- Poste personnel (souvent un Mac), `watch` lancé dans un terminal ; un ticket prend de dix minutes à quelques heures.
- La page est consultée de temps en temps, souvent dans un onglet laissé ouvert à côté de l'éditeur et de GitLab.
- `watch` lit les commandes `/saver` toutes les 30 s environ et confirme d'une réaction ✅ ou ❌ ; s'il est arrêté, rien n'avance et les commandes attendent son prochain démarrage.
- Données : fichiers locaux de `~/.sprintsaver/` (états des tickets, résumés de phase, transcripts des sessions, verrou de `watch`, curseurs des commandes) et API GitLab via la connexion glab pour la file d'attente.

## Capabilities and Constraints

- Lancement par `sprintsaver ui`, séparé de `watch` : la page marche aussi quand `watch` est arrêté (historique, blocages).
- Sert uniquement sur l'hôte local.
- Les actions (retry, skip, stop, go, fix, next…) postent la commande `/saver` correspondante en commentaire du ticket, avec le compte glab de l'utilisateur. Le serveur n'écrit rien d'autre : ni état local, ni autre écriture GitLab. Seules les commandes valides dans l'état du ticket sont proposées.
- Avec un jeton de projet, le commentaire serait signé du bot : il faut que ce compte figure dans `commands.allowedUsers` pour être écouté.
- Textes visibles en français. Vocabulaire du moteur : phases Analyse, Tests, Code, Review, CI, Livraison ; « bloqué », « en pause », « plan à valider », « livré en review ».

## Brand Commitments

- Nom : SprintSaver. Icône : une bouée (`ui/icon.svg`), créée pour l'interface de suivi.
- Même niveau de finition que le projet piano-training de l'utilisateur, demandé explicitement.
- Style choisi par l'utilisateur pour l'interface de suivi : une application chaleureuse (cartes douces sur fond teinté, une seule couleur vive réservée aux actions), « standard mais professionnel », avec le vocabulaire d'une équipe de développement (backlog, en cours, code review, pipeline, MR, critères d'acceptation). Référence de finition : GitLab et Linear.

## Evidence on Hand

- Données réelles locales (quelques tickets livrés sur un projet privé) : utiles pour vérifier la page, à ne pas publier.
- Captures du README : données de démonstration synthétiques, signalées comme telles. Aucun chiffre d'usage, témoignage ou client à inventer.

## Product Principles

1. Un coup d'œil suffit : est-ce que ça tourne, sur quoi, et est-ce qu'on m'attend.
2. Ce qui attend l'utilisateur passe avant le reste : blocage, plan à valider, pause.
3. Agir là où le ticket vit : une action est une commande `/saver` sur GitLab, visible et traçable par tous.
4. Fidèle au moteur : la page montre l'état réel des fichiers et de GitLab, sans rien supposer.
5. Discret : local, en lecture, sauf la commande demandée.

## Accessibility & Inclusion

Lisible d'un coup d'œil et à distance (états distincts sans dépendre de la seule couleur), navigable au clavier, `prefers-reduced-motion` respecté, thèmes clair et sombre.
