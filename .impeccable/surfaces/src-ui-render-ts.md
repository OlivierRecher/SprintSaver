---
version: 1
slug: "src-ui-render-ts"
primary_target: "src/ui/render.ts"
related_targets: ["ui/styles.css"]
---

# Interface de suivi (`sprintsaver ui`)

- **Portée** : la page de suivi servie par `sprintsaver ui` (vue d'ensemble et page d'un ticket). Mode : Operate.
- **Public et tâche** : le développeur qui a délégué ses tickets `auto::ready`. Il ouvre l'onglet de temps en temps et doit savoir en quelques secondes si un ticket tourne et où il en est, ce qui requiert son action (blocage, plan à valider, pause), et ce qui vient ensuite dans le backlog. Il agit en un clic : la page poste la commande `/saver` sur le ticket.
- **Contraintes** : textes en français, vocabulaire d'équipe de développement (backlog, en cours, code review, pipeline, MR, itération, critères d'acceptation) ; local, sans script tiers ni police externe (CSP `self`) ; clair et sombre ; actions limitées à celles que le moteur accepte.
- **Choix de l'utilisateur** : la carte « application grand public » du deuxième tour, « standard mais professionnel, avec les bons termes sprint et développement ». Référence de finition : GitLab et Linear.
- **Moment mémorable** : la couleur d'action n'apparaît que là où l'on peut agir ; d'un coup d'œil, l'orange dit « ceci t'attend ».

## Direction contract

THESIS : un tableau de bord d'équipe chaleureux et sobre, où l'orange ne sert qu'à agir ; il refuse le tableau de bord gris à pastilles colorées partout, où l'état et l'action se confondent.

OWN-WORLD : fond chaud teinté (sable clair, brun très sombre en thème sombre), cartes blanches à grands rayons et ombre douce teintée de brun, sans-serif humaniste arrondie (Figtree, auto-hébergée) et mono système pour branches et commandes ; une seule couleur vive, orange #ff5a1f, sur les boutons d'action uniquement ; états en pastilles neutres teintées avec icône et mot.

STORY : l'utilisateur voit le ticket en cours et son étape, comprend ce qui l'attend, puis agit ; un bouton orange poste la commande sur GitLab, la page confirme et montre quand watch l'a lue.

FIRST VIEWPORT : barre du haut (marque, pastille d'état de watch, projets, thème). Colonne gauche large : « En cours », une carte par ticket (référence, type, branche, titre, phrase d'état, six étapes en pastilles avec durée et note, journal de session, temps actif et coût, actions). Colonne droite 548 px : « Action requise » (cartes avec pastille d'état, raison, boutons), puis « Backlog » (liste numérotée, Prioriser). Sous la gauche : « Livrés ».

FORM : application grand public chaleureuse rendue professionnelle (catalogue digital-design-canon-warm-consumer-app-surface), choisie par l'utilisateur au deuxième tour, registre audacieux. seed:8d414791db28e164

FINISH : unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
