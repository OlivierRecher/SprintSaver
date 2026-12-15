---
name: "SprintSaver · suivi"
description: "Page de suivi locale de SprintSaver : ce qui tourne, ce qui t'attend, ce qui vient."
colors:
  action: "#ff5a1f"
  action-hover: "#ff6d38"
  action-press: "#ec4b12"
  action-ink: "#231c18"
  action-tint: "#fff1ea"
  bg: "#f6efe6"
  bg-2: "#efe4d6"
  surface: "#ffffff"
  surface-2: "#fbf7f2"
  line: "#f0e6da"
  line-2: "#e1d2bf"
  ink: "#2a2420"
  ink-2: "#6b5848"
  ok: "#2c7a4b"
  blocked-bg: "#f6e0d6"
  plan-bg: "#ece6d1"
  paused-bg: "#ebe4dc"
  notice-bg: "#f7e8c9"
  current-bg: "#2a2420"
  current-ink: "#ffffff"
  danger: "#b3261e"
  danger-tint: "#fdeceb"
  danger-fill: "#b3261e"
  danger-fill-ink: "#ffffff"
  action-dark: "#ff6a33"
  action-hover-dark: "#ff7d4d"
  action-press-dark: "#f05a22"
  action-ink-dark: "#1c1511"
  action-tint-dark: "#3a241a"
  bg-dark: "#1a1613"
  bg-2-dark: "#3a3129"
  surface-dark: "#221d19"
  surface-2-dark: "#29231e"
  line-dark: "#322a23"
  line-2-dark: "#463b31"
  ink-dark: "#f4ece3"
  ink-2-dark: "#bba996"
  ok-dark: "#63c48d"
  blocked-bg-dark: "#4a281d"
  plan-bg-dark: "#3b3622"
  paused-bg-dark: "#352e27"
  notice-bg-dark: "#3d321b"
  current-bg-dark: "#f4ece3"
  current-ink-dark: "#1a1613"
  danger-dark: "#ff8fa8"
  danger-tint-dark: "#3d1c26"
  danger-fill-dark: "#e9607c"
  danger-fill-ink-dark: "#1a1613"
typography:
  display:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "26px"
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  headline:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "21px"
    fontWeight: 800
    lineHeight: "30px"
    letterSpacing: "-0.01em"
  stat:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "24px"
    fontWeight: 800
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  brand:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "20px"
    fontWeight: 800
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "19px"
    fontWeight: 800
    lineHeight: 1.3
  lead:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.5
  title-row:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "15.5px"
    fontWeight: 700
    lineHeight: 1.35
  body:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "tnum"
  button:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1
  step:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "14.5px"
    fontWeight: 700
  label:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "13.5px"
    fontWeight: 700
  caption:
    fontFamily: "Figtree, ui-rounded, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.4
  mono:
    fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Mono', Menlo, Consolas, monospace"
    fontSize: "0.86em"
    fontWeight: 500
    lineHeight: 1.4
rounded:
  card: "20px"
  banner: "14px"
  control: "12px"
  control-sm: "10px"
  tile: "9px"
  focus: "6px"
  pill: "999px"
spacing:
  gutter: "40px"
  gutter-narrow: "16px"
  columns: "32px"
  sections: "30px"
  card-now: "28px"
  card-attn: "24px"
  row: "20px"
  stack: "14px"
  inline: "10px"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.action-ink}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.action-hover}"
  button-primary-active:
    backgroundColor: "{colors.action-press}"
  button-neutral:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "44px"
  button-neutral-hover:
    backgroundColor: "{colors.action-tint}"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.danger}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "44px"
  button-danger-hover:
    backgroundColor: "{colors.danger-tint}"
  button-danger-fill:
    backgroundColor: "{colors.danger-fill}"
    textColor: "{colors.danger-fill-ink}"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "44px"
  button-sm:
    rounded: "{rounded.control-sm}"
    padding: "0 13px"
    height: "36px"
  icon-button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    size: "38px"
  pill:
    backgroundColor: "{colors.bg-2}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 12px 0 10px"
    height: "28px"
  pill-blocked:
    backgroundColor: "{colors.blocked-bg}"
  pill-plan:
    backgroundColor: "{colors.plan-bg}"
  pill-paused:
    backgroundColor: "{colors.paused-bg}"
  pill-type:
    textColor: "{colors.ink-2}"
    rounded: "{rounded.pill}"
    padding: "0 10px"
    height: "24px"
  count:
    backgroundColor: "{colors.bg-2}"
    rounded: "{rounded.pill}"
    padding: "0 9px"
    height: "26px"
  step-todo:
    textColor: "{colors.ink-2}"
    typography: "{typography.step}"
    rounded: "{rounded.pill}"
    padding: "9px 12px"
    height: "40px"
  step-done:
    backgroundColor: "{colors.bg-2}"
    textColor: "{colors.ink}"
  step-current:
    backgroundColor: "{colors.current-bg}"
    textColor: "{colors.current-ink}"
  step-blocked:
    backgroundColor: "{colors.blocked-bg}"
    textColor: "{colors.ink}"
  step-paused:
    backgroundColor: "{colors.plan-bg}"
    textColor: "{colors.ink}"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
  card-now:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "22px 28px 20px"
  card-attention:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "20px 24px 22px"
  session-tile:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-2}"
    rounded: "{rounded.tile}"
    size: "30px"
  watch:
    backgroundColor: "{colors.bg-2}"
    rounded: "{rounded.pill}"
    padding: "7px 16px 7px 12px"
    height: "36px"
  watch-off:
    backgroundColor: "{colors.notice-bg}"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
    height: "44px"
  notice:
    backgroundColor: "{colors.notice-bg}"
    rounded: "{rounded.banner}"
    padding: "13px 16px"
  dialog:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "26px"
    width: "min(540px, calc(100vw - 32px))"
  toast:
    backgroundColor: "{colors.current-bg}"
    textColor: "{colors.current-ink}"
    rounded: "{rounded.banner}"
    padding: "12px 18px"
---

# Design System: SprintSaver · suivi

La page servie en local par `sprintsaver ui`, façon application d'équipe chaleureuse : fond sable, cartes blanches à grands rayons, une sans-serif arrondie et une seule couleur vive. L'orange ne sert qu'à agir ; les états passent par des pastilles teintées avec icône et mot. Le thème sombre est une variante du même système (brun très sombre, encre crème). Sources : `ui/styles.css` (jetons sur `:root`), `src/ui/render.ts` (balisage, icônes, vocabulaire), `ui/app.js` (comportement).

## Overview

**Creative North Star: "La bouée sur le sable"**

Le fond est calme, chaud et presque monochrome : sable, brun, crème. Sur ce fond, l'orange de la bouée (l'icône de SprintSaver) n'apparaît que là où l'utilisateur peut saisir quelque chose. D'un coup d'œil, l'orange dit « ceci t'attend » ; tout le reste se lit sans lui. La finition vise GitLab et Linear, en plus chaleureux.

La densité est celle d'un tableau de bord d'équipe : une colonne large pour le travail en cours, une colonne étroite pour ce qui requiert une action puis le backlog. Les cartes portent l'information, sans bordure, posées sur le fond par une ombre douce teintée de brun. Aucun état ne dépend de la seule couleur : chacun a une icône et un mot.

### Principes

- **L'orange agit, il n'informe pas.** Un bouton orange poste une commande `/saver` sur le ticket. Un état n'est jamais orange.
- **Ce qui attend l'utilisateur passe d'abord.** « Action requise » tient le haut de la colonne droite, et passe en tête de page quand il ne reste qu'une colonne.
- **Un état, une pastille.** Fond teinté sourd, icône, mot : « Bloqué en code review », « Plan à valider », « En pause ».
- **Le vocabulaire d'une équipe de développement.** Backlog, en cours, code review, pipeline, MR, critères d'acceptation, en français et en tutoyant.

### Contraintes (CSP)

La page est servie avec `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'`. Pour tout nouvel écran :

- aucun attribut `style`, aucune balise `<style>` ni `<script>` en ligne : les styles vivent dans `ui/styles.css`, le comportement dans `ui/app.js` ;
- police auto-hébergée (Figtree, `ui/fonts/`, licence OFL) et préchargée ; aucune police ni aucun script tiers ;
- icônes en sprite SVG inséré une fois dans la page (`<symbol>` puis `<use href="#i-nom">`) : ni police d'icônes, ni image externe.

**Key Characteristics:**
- Fond sable teinté, cartes blanches de rayon 20 px, ombre brune diffuse.
- Une seule couleur vive, l'orange, réservée aux boutons qui agissent.
- Un rouge distinct (bordeaux en clair, rose en sombre) pour les actions risquées.
- États en pastilles teintées neutres, avec icône et mot.
- Frise de six étapes en gélules reliées par un trait.
- Repli par container queries ; ordre « action d'abord » sur écran étroit.
- Figtree partout, mono système pour branches, commandes et fichiers, chiffres tabulaires.

## Colors

Une palette chaude et presque monochrome (sable, brun, crème), un orange vif pour agir, un rouge à part pour le risque et des teintes d'état sourdes. Tous les jetons sont des propriétés de `:root`. Le thème sombre les redéfinit sous `prefers-color-scheme: dark` (sauf si `data-theme="light"`) et sous `:root[data-theme="dark"]` ; le bouton de thème mémorise le choix (`localStorage`, clé `sprintsaver-theme`), et sans choix la page suit le système. Dans le frontmatter, la valeur sombre d'un jeton porte le suffixe `-dark`.

### Primary

| Jeton | Rôle | Clair | Sombre |
| --- | --- | --- | --- |
| `--action` **Orange bouée** | fond du bouton d'action, contour des boutons d'une carte « Action requise », bordure au survol | `#ff5a1f` | `#ff6a33` |
| `--action-hover` | survol du bouton d'action | `#ff6d38` | `#ff7d4d` |
| `--action-press` | appui sur le bouton d'action | `#ec4b12` | `#f05a22` |
| `--action-ink` **Brun de bouée** | texte sur l'orange (5,4:1 en clair) : jamais du blanc | `#231c18` | `#1c1511` |
| `--action-tint` | fond d'un bouton survolé ou ciblé au clavier | `#fff1ea` | `#3a241a` |

### Neutral

| Jeton | Rôle | Clair | Sombre |
| --- | --- | --- | --- |
| `--bg` **Sable clair** | fond de page, tuiles du journal, rang du backlog, aperçu de commande | `#f6efe6` | `#1a1613` |
| `--bg-2` **Sable foncé** | pastilles neutres, étapes faites, compteurs, pastille watch | `#efe4d6` | `#3a3129` |
| `--surface` | cartes, dialogue, boutons neutres, champs | `#ffffff` | `#221d19` |
| `--surface-2` | survol des boutons qui n'agissent pas (thème, Annuler) | `#fbf7f2` | `#29231e` |
| `--line` | filets à l'intérieur des cartes et entre les lignes | `#f0e6da` | `#322a23` |
| `--line-2` | contour des boutons et champs, pointillé des étapes à venir, bas de la barre, soulignés | `#e1d2bf` | `#463b31` |
| `--ink` **Brun encre** | texte, anneau de focus | `#2a2420` | `#f4ece3` |
| `--ink-2` | texte secondaire : références, méta, notes, libellés de chiffres | `#6b5848` | `#bba996` |

### États

| Jeton | Rôle | Clair | Sombre |
| --- | --- | --- | --- |
| `--ok` | icônes de réussite seulement : watch actif, livré, critère prouvé, commande lue | `#2c7a4b` | `#63c48d` |
| `--blocked-bg` | pastille « Bloqué », étape bloquée, erreur du dialogue, résultat « bloqué » ou « erreur » | `#f6e0d6` | `#4a281d` |
| `--plan-bg` | pastille « Plan à valider », étape en pause, résultat « à refaire » | `#ece6d1` | `#3b3622` |
| `--paused-bg` | pastille « En pause » | `#ebe4dc` | `#352e27` |
| `--notice-bg` | bandeaux (watch arrêté, actions désactivées, backlog illisible, serveur injoignable), pastille « watch arrêté » | `#f7e8c9` | `#3d321b` |
| `--current-bg` / `--current-ink` | inversion : étape en cours, dernière action de session, toast | `#2a2420` / `#ffffff` | `#f4ece3` / `#1a1613` |
| `--danger` **Rouge risque** | texte et contour des boutons risqués | `#b3261e` | `#ff8fa8` |
| `--danger-tint` | fond d'un bouton risqué survolé | `#fdeceb` | `#3d1c26` |
| `--danger-fill` / `--danger-fill-ink` | bouton de confirmation d'une action risquée, dans le dialogue | `#b3261e` / `#ffffff` | `#e9607c` / `#1a1613` |

### Named Rules

**La règle de la bouée.** L'orange ne sert qu'aux boutons qui agissent. Plein : l'action attendue d'une carte « Action requise » (Relancer, Valider le plan, Reprendre, Répondre aux questions) et l'envoi du dialogue. En contour : les autres boutons d'une carte « Action requise ». Ailleurs (En cours, Backlog, Livrés), les boutons restent neutres et ne prennent l'orange qu'au survol ou au focus clavier. Hors des boutons, l'orange n'existe que dans l'icône de l'application, le caret de saisie et la sélection de texte (à 28 %).

**La règle du rouge à part.** Le rouge `--danger` ne marque que les actions risquées (Arrêter maintenant, Livrer sans pipeline vert, Livrer sans code review) : contour et texte rouges, puis bouton rouge plein pour confirmer. Un ticket bloqué n'est pas rouge : il prend la teinte sourde `--blocked-bg`.

**La règle de l'état sourd.** Les teintes d'état sont des fonds pâles en clair et profonds en sombre, jamais saturés ; le texte posé dessus reste `--ink`, et une icône et un mot portent le sens.

## Typography

**Police :** Figtree (variable 300 à 900, auto-hébergée en deux sous-ensembles latin et latin-ext, `font-display: swap`), repli `ui-rounded, system-ui, -apple-system, "Segoe UI", sans-serif`.
**Mono :** pile système (`ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace`).

**Character :** une sans-serif humaniste arrondie en graisses franches (800 pour les titres, 700 pour les libellés) donne le ton chaleureux ; la mono signale ce qui se tape ou se copie. `font-variant-numeric: tabular-nums` sur toute la page : durées, coûts et compteurs s'alignent.

### Hierarchy

- **Display** (800, 26 px, 22 px sous 720 px, 1,25, -0,015em, `text-wrap: balance`) : titre du ticket en cours et de la page d'un ticket.
- **Headline** (800, 21 px, interligne 30 px, -0,01em) : titres de section (En cours, Action requise, Backlog, Livrés), suivis d'un compteur en pastille.
- **Stat** (800, 24 px, 20 px en carte étroite, 1,15) : temps actif, coût des sessions, critères testables, au-dessus d'un libellé 13,5 px `--ink-2`.
- **Brand** (800, 20 px) : « SprintSaver » dans la barre.
- **Title** (800, 19 px, 1,3) : titre d'une carte « Action requise ».
- **Lead** (600, 17 px) : phrase d'état (« Boucle tests / correctifs · itération 2 sur 5 »), suivie d'un complément en 15 px `--ink-2`.
- **Title-row** (700, 15,5 px, 1,35) : titre d'une ligne de backlog ou de livrés ; 600 15 px pour les critères et les tests.
- **Body** (400, 15 px, 1,5) : texte courant, raisons, effets.
- **Button** (600, 15 px ; 700 sur le bouton d'action) et **Step** (700, 14,5 px) : boutons et gélules de la frise.
- **Label** (700, 13,5 px) : pastilles.
- **Caption** (400, 13 à 14 px, `--ink-2`) : méta (« boutique#139 · livré il y a 1 h 35 »), sous-titres de section, notes d'étape (13 px sur 19 px), rappels.
- **Mono** (500, 0,86em) : branches, commandes `/saver`, chemins de fichiers, détail des actions de session.

### Named Rules

**La règle des deux voix.** Figtree pour tout ce qui se lit, mono pour ce qui se tape ou se copie (branche, commande, fichier). Pas de troisième famille.

## Layout

- **Barre du haut :** hauteur 72 px au moins, marges 40 px, filet `--line-2` en bas. À gauche la marque et la pastille watch, à droite les projets, l'utilisateur et le bouton de thème.
- **Vue d'ensemble :** 1520 px au plus, marges 26/40/56 px. Grille à deux colonnes, `minmax(0, 1fr)` et 548 px, écart 32 px : à gauche « En cours » puis « Livrés », à droite « Action requise » puis « Backlog ». Sections espacées de 30 px, cartes empilées à 14 px.
- **Page d'un ticket :** lien « Vue d'ensemble », carte du ticket sur toute la largeur, puis la même grille : Sessions, Plan, Rétro à gauche ; Critères d'acceptation et Tests écrits à droite.
- **Fenêtre :**
  - jusqu'à 1400 px : colonne droite de 460 px, écart 24 px ;
  - jusqu'à 1080 px : une seule colonne. Sur la vue d'ensemble, les colonnes passent en `display: contents` et l'ordre devient Action requise, En cours, Backlog, Livrés ;
  - jusqu'à 720 px : marges 16 px, barre sur deux lignes sans projets ni utilisateur, cartes à 18 px, heures du journal masquées, actions du backlog sous le titre, boutons de 42 px.
- **Conteneurs.** Le repli suit la largeur de la carte, pas celle de la fenêtre (`container-type: inline-size`) :
  - carte du ticket et carte « Action requise » : la frise passe à 3 colonnes à 760 px, à 2 à 420 px ; à 640 px, le journal de session prend toute la largeur et les chiffres passent dessous, sur une ligne de trois ;
  - liste des livrés : à 700 px, la colonne coût disparaît et la preuve des critères passe sur une deuxième ligne ; à 460 px, la durée disparaît aussi.
- **Rythme :** 40 (marges), 32 (colonnes), 30 (sections), 28 (intérieur de la carte en cours), 24 et 20 (carte « Action requise », lignes de liste), 14 (cartes empilées), 10 (boutons et éléments d'une ligne).

## Elevation & Depth

Système hybride : les cartes n'ont pas de bordure et se posent sur le fond par une ombre ambiante à deux couches, teintée de brun ; à l'intérieur, des filets `--line` séparent les bandes. En sombre, l'ombre devient noire et un anneau intérieur de 1 px (`#3a3129`) dessine le bord des cartes.

### Shadow Vocabulary

- **Carte** (`box-shadow: 0 1px 2px rgb(84 56 30 / 0.05), 0 14px 36px -12px rgb(84 56 30 / 0.16)` ; sombre `inset 0 0 0 1px #3a3129, 0 1px 2px rgb(0 0 0 / 0.3), 0 14px 36px -12px rgb(0 0 0 / 0.55)`) : toutes les cartes.
- **Flottant** (`box-shadow: 0 24px 60px -18px rgb(84 56 30 / 0.35)` ; sombre `rgb(0 0 0 / 0.7)`) : dialogue et toast.
- **Bouton d'action** (`box-shadow: 0 8px 18px -8px rgb(236 75 18 / 0.55)` ; sombre `0 6px 16px -6px rgb(0 0 0 / 0.6)`) : lueur orange sous le bouton plein.
- **Voile** (`rgb(42 36 32 / 0.38)`) : derrière le dialogue.

### Named Rules

**La règle du seul relief.** Seuls les cartes, le dialogue, le toast et le bouton d'action ont une ombre. Pastilles, lignes de liste et boutons neutres restent à plat.

## Shapes

Grands rayons doux et gélules.

- Cartes et dialogue : rayon 20 px.
- Bandeaux et toast : 14 px.
- Boutons, bouton de thème, champs, aperçu de commande, erreur du dialogue : 12 px ; petits boutons : 10 px.
- Tuiles d'icône du journal : 9 px ; rang du backlog : cercle.
- Pastilles, gélules de la frise, compteurs, pastille watch : 999 px.
- Contours de 1,5 px (boutons, champs, étapes), filets de 1 px.
- Anneau de focus : 3 px `--ink`, décalé de 2 px, rayon 6 px.

## Components

### Buttons

- **Forme :** 44 px de haut (42 px sous 720 px), padding 0 18 px, rayon 12 px, contour 1,5 px. Petit (« Prioriser ») : 36 px, padding 0 13 px, rayon 10 px, 14 px.
- **Action :** fond orange, texte `--action-ink` en 700, lueur orange. Survol `--action-hover`, appui `--action-press`.
- **Neutre :** fond `--surface`, contour `--line-2`, texte `--ink`. Survol et focus clavier : contour orange et fond `--action-tint`. Dans une carte « Action requise », le contour est orange au repos.
- **Risque :** contour rouge à 55 %, texte rouge ; survol : contour plein et fond `--danger-tint`. Dans le dialogue, la confirmation d'une action risquée est rouge pleine.
- **Lien d'action** (« Demander le plan ») : texte souligné de 1,5 px `--line-2`, souligné orange au survol.
- **Bouton d'icône** (thème) : 38 px, rayon 12 px, contour `--line-2`, survol `--surface-2`.
- **Appui :** échelle 0,96 (0,94 pour le bouton d'icône) en 160 ms. Occupé ou désactivé : opacité 0,6, curseur d'attente.
- « Annuler » reste neutre au survol : il n'agit pas.

### Pastilles

- **Style :** gélule de 28 px, padding 0 12 px 0 10 px, fond `--bg-2`, 700 13,5 px, icône de 16 px puis le mot.
- **États :** « Bloqué en code review » ou « Bloqué · question à l'auteur » (`--blocked-bg`, octogone barré), « Plan à valider » (`--plan-bg`, document coché), « En pause » (`--paused-bg`, pause). Neutres (`--bg-2`) : « prioritaire » avec une flèche vers le haut, options du ticket, statut d'un critère (prouvé, testable, non testable).
- **Type de ticket** (« feature ») : 24 px, sans fond, contour `--line-2`, texte `--ink-2` 600 13 px.
- **Compteur de section :** 26 px, fond `--bg-2`, 700 14 px.
- **Résultat de session** (tableau) : petite gélule 600 13 px, `--bg-2` (ok), `--blocked-bg` (bloqué, erreur), `--plan-bg` (à refaire).

### Cartes

- **Corner Style :** 20 px. **Background :** `--surface`. **Shadow Strategy :** ombre de carte (voir Elevation & Depth). **Border :** aucune en clair, anneau intérieur en sombre.
- **Ticket en cours :** trois bandes séparées par des filets `--line`. Tête (22/28/20 px) : référence, type, branche en mono poussée à droite, titre, phrase d'état, frise. Milieu : journal de session à gauche, chiffres clés à droite dans une colonne de 190 px séparée par un filet. Pied : liens « Ticket GitLab » et « Historique des sessions », boutons, rappel « Chaque bouton poste une commande /saver en commentaire du ticket ; watch la lit en 30 s environ. », commandes postées.
- **Action requise** (20/24/22 px) : pastille d'état et référence sur une ligne, titre lié au ticket, raison, détail en `--ink-2`, questions numérotées, lien MR « en draft », boutons, commandes postées. Une commande postée affiche « posté sur GitLab, en attente de watch » avec une icône qui pulse, puis « lu par watch » coché vert.
- **Vide :** carte avec une icône de 22 px et une phrase en `--ink-2` (« Rien à débloquer. », « Aucune MR livrée pour l'instant. »).

### Frise des étapes

Six étapes en gélules dans une grille : Analyse, Tests, Développement, Code review, CI, Livraison.

- **Gélule :** 40 px au moins, padding 9/12 px, contour 1,5 px, 700 14,5 px, icône de 18 px.
- **États :** à venir, contour pointillé `--line-2`, texte `--ink-2`, cercle vide ; fait, fond `--bg-2` et coche ; en cours, inversée (`--current-bg`, `--current-ink`) avec un disque à moitié plein qui tourne en 2,4 s tant que le ticket tourne ; bloqué, `--blocked-bg` et octogone ; en pause, `--plan-bg` et pause.
- **Trait :** 2 px entre deux gélules, à mi-hauteur, `--line-2`, puis `--ink-2` après une étape faite. Il disparaît en fin de rangée quand la frise se replie sur 3 puis 2 colonnes.
- **Note :** sous chaque gélule, la durée en gras (ou le mot de l'état), puis une note (« correctifs 2/5 », « review 0/3 », « MR à ouvrir ») en 13 px sur 19 px. Elle est en `contain: inline-size` : seules les gélules dimensionnent la frise.
- Chaque gélule porte son état en texte caché pour les lecteurs d'écran (« Tests : fait »).

### Journal de session

Les dernières actions de l'agent, une par ligne : tuile de 30 px (rayon 9 px, fond `--bg`, icône de l'outil), nom de l'outil en gras, détail en mono tronqué, heure relative. La tuile de l'action la plus récente est inversée. Le titre dit la session (« Session en cours : correction des tests n° 2 · depuis 2 min 23 »).

### Listes

- Lignes séparées par des filets `--line`, padding 12/20 px, sur une carte.
- **Backlog :** rang dans un cercle de 30 px (fond `--bg`, 800), méta (« app-mobile#33 · étiqueté il y a 40 min »), titre lié au ticket ; à droite, « Prioriser » (petit bouton neutre) ou la pastille « prioritaire », puis « Demander le plan ».
- **Livrés :** cercle coché vert, méta (« livré il y a 1 h 35 »), titre, lien MR (`!212`), temps actif, coût, preuve (« 6/6 prouvés · 1 non testable »).
- **Critères et tests** (page d'un ticket) : icône d'état, texte, statut en pastille ou fichier en mono.
- **Tableau des sessions :** en-têtes 700 13 px `--ink-2`, colonnes numériques alignées à droite.

### Inputs / Fields

- **Style :** `select` (44 px) et `textarea` (96 px au moins, redimensionnable en hauteur) : contour 1,5 px `--line-2`, rayon 12 px, fond `--surface`, 15 px sur 1,45.
- **Focus :** anneau 3 px `--ink` décalé de 1 px.
- **Erreur :** bloc `--blocked-bg`, rayon 12 px, `role="alert"`.

### Dialogue de confirmation

Toute action passe par lui. `<dialog>` modal de 540 px au plus, padding 26 px, rayon 20 px, ombre flottante, voile brun. Dans l'ordre : le libellé de l'action et la référence du ticket en `--ink-2` ; la phrase d'effet ; l'aperçu exact du commentaire (« Commentaire posté sur le ticket avec ton compte GitLab : », mono sur fond `--bg`), mis à jour à chaque frappe ; selon l'action, « Relancer depuis » (liste), « Consigne pour les sessions (facultative) » ou « Ta réponse aux questions » ; à droite, « Annuler » (neutre) puis l'envoi (orange, ou rouge plein pour une action risquée), dont le libellé suit le choix (« Relancer depuis Code review »). Après l'envoi, un toast confirme : « Valider le plan : posté sur boutique#151. watch le lira dans 30 s environ. »

### Navigation

- **Marque :** icône de 34 px (rayon 11 px) et « SprintSaver » en 800 20 px. L'icône (`ui/icon.svg`) est une bouée crème et orange sur une tuile brun encre.
- **Pastille watch :** 36 px, fond `--bg-2`, point vert qui pulse, « watch actif depuis 07:19 ». Arrêté : fond `--notice-bg`, icône pause, « watch arrêté ».
- **Page d'un ticket :** lien « Vue d'ensemble » précédé d'une flèche.
- Le titre de l'onglet compte ce qui attend : « (2) SprintSaver · suivi ».

### Bandeaux et toast

- **Bandeau :** fond `--notice-bg`, rayon 14 px, icône puis phrase dont le début est en gras (« watch est arrêté. », « Actions désactivées. »). Un bandeau sous la barre signale la perte du serveur (« Serveur injoignable : la page n'est plus à jour. »).
- **Toast :** en bas au centre, inversé (`--current-bg`), rayon 14 px, 600, ombre flottante, 6 s.

### Icônes

Un jeu dessiné de 26 symboles (grille 24, trait 1,75 px à bouts ronds, `currentColor`), en sprite SVG inséré une fois par page. 18 px par défaut, 16 px dans les pastilles et les tuiles, 14 px pour le lien externe, 22 px dans les états vides. Toujours `aria-hidden` et toujours accompagnées d'un mot.

### Vocabulaire

- **Sections :** En cours, Action requise, Backlog, Livrés ; page d'un ticket : Sessions, Plan, Rétro, Critères d'acceptation, Tests écrits.
- **Étapes :** Analyse, Tests, Développement, Code review, CI, Livraison ; états : fait, en cours, bloqué, en pause, à venir.
- **Phrases d'état :** Préparation du worktree, Écriture des tests d'acceptation, Boucle tests / correctifs · itération 2 sur 5, Code review · tour 2 sur 3, Pipeline CI · relance 1 sur 3, Push et ouverture de la MR, Livraison : rebase et rédaction de la MR, Retouche de la MR (retours de review), En attente de reprise.
- **Actions :** Prioriser, Demander le plan, Pause après l'étape, Arrêter maintenant, Valider le plan, Reprendre, Répondre aux questions, Relancer, Relancer depuis…, Livrer sans pipeline vert, Livrer sans code review, Mettre en pause, Corriger la MR.
- **Termes :** ticket, MR (`!98`, « en draft », « prête à relire »), branche, pipeline, critères d'acceptation (prouvés, testables), session, itération, tour. On tutoie (« assignées à toi », « ta validation »).

### Mouvement

- **Appui :** échelle en 160 ms sur `cubic-bezier(0.2, 0.8, 0.2, 1)` ; couleurs en 150 ms.
- **Entrées :** dialogue (montée de 10 px, échelle 0,98, 220 ms), toast (12 px, 260 ms), nouvelle ligne du journal après un rafraîchissement (6 px, 320 ms), toutes sur `cubic-bezier(0.16, 1, 0.3, 1)`.
- **Boucles d'état seulement :** point de watch (pulsation 2,4 s), icône de l'étape en cours (rotation 2,4 s), commande postée en attente (pulsation 1,6 s).
- **Rafraîchissement :** sur la vue d'ensemble, le contenu est remplacé toutes les 3 s (avec ETag), sauf onglet caché, dialogue ouvert ou texte sélectionné ; le focus est conservé. Les temps relatifs se mettent à jour chaque seconde (« à l'instant », « il y a 2 min 05 », puis la date au-delà de deux jours).
- `prefers-reduced-motion` ramène animations et transitions à 1 ms, en une seule itération.

## Do's and Don'ts

### Do:
- Réserver l'orange aux boutons qui postent une commande : plein pour l'action attendue d'une carte « Action requise » et pour l'envoi du dialogue, en contour pour les autres boutons de cette carte.
- Laisser neutres au repos les boutons des autres zones ; l'orange n'y vient qu'au survol et au focus clavier.
- Donner à chaque état une pastille teintée, une icône et un mot.
- Marquer en rouge `--danger` les actions qui interrompent ou contournent une étape, et les confirmer par un bouton rouge plein.
- Faire passer toute action par le dialogue, avec l'aperçu exact du commentaire `/saver`.
- Replier un composant selon la largeur de son conteneur (`container-type: inline-size`), pas selon la fenêtre.
- Placer « Action requise » en tête dès qu'il ne reste qu'une colonne.
- Écrire en français avec le vocabulaire d'équipe : En cours, Action requise, Backlog, Livrés, Développement, Code review, Pipeline, MR.
- Déclarer toute nouvelle couleur comme jeton sur `:root`, avec sa valeur dans les deux blocs du thème sombre.

### Don't:
- Ne pas utiliser l'orange pour un état, un titre, un lien de navigation ou un fond décoratif.
- Ne pas écrire en blanc sur l'orange : le texte d'un bouton d'action est `--action-ink`.
- Ne pas colorer un état bloqué avec le rouge `--danger` : il est réservé au risque d'une action.
- Ne pas distinguer deux états par la seule couleur.
- Ne pas ajouter d'attribut `style`, de balise `<style>` ou `<script>` en ligne, ni de police ou de script tiers : la CSP `self` les bloque.
- Ne pas utiliser de police d'icônes ni de caractères en guise d'icônes : les icônes viennent du sprite SVG.
- Ne pas border les cartes en thème clair, ni donner une ombre aux pastilles, aux lignes de liste ou aux boutons neutres.
