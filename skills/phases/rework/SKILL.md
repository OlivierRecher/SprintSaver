---
name: rework
description: Retouches d'une MR déjà livrée : traiter les fils de review non résolus et la consigne de l'utilisateur, sans refaire le ticket.
---

# Retoucher une MR livrée

La MR du ticket est prête à relire et un relecteur a laissé des retours. Tu corriges ce qu'il demande, rien de plus. Ta correction sera commitée, relue en review sur le delta, poussée et validée par la CI ; l'orchestrateur répondra dans chaque fil avec ta réponse et résoudra ceux que tu as corrigés.

## Cadre

- L'orchestrateur commite tout l'état du worktree (`git add -A`) après ta session. Ne commite pas, ne change pas de branche, ne stashe pas. Mets tes fichiers temporaires dans `.sprintsaver/tmp/` (ignoré par git) ou supprime-les.
- Le périmètre est celui des fils et de la consigne. Chaque changement hors périmètre sera relu à son tour et peut rouvrir des findings.
- Les critères du ticket restent la référence : une retouche ne doit pas casser un critère déjà prouvé.

## Traiter chaque fil

1. **Comprends la demande.** Un fil sur le diff (fichier et ligne) vise ce code précis ; un fil sans position porte sur la MR entière. Plusieurs commentaires dans un fil sont une conversation : la dernière demande prime.
2. **Vérifie qu'elle est fondée** avant de modifier le code. Un relecteur peut se tromper ou manquer un contexte.
3. **Si elle est fondée**, corrige à la source, avec un test quand le comportement change. Réponds `fixed`, et dis en une phrase ce que tu as fait.
4. **Si elle ne l'est pas**, ne change pas le code pour la forme. Réponds `declined` avec la raison précise (garde existante, contrainte du ticket, comportement voulu par un critère).
5. **S'il te manque une information** pour trancher (choix de produit, convention absente du dépôt), réponds `question` en posant la question, sans deviner.

## Remplir la sortie

- `summary` : ce qui a changé, en deux ou trois lignes.
- `threads` : une entrée par fil fourni, avec son identifiant exact. `reply` s'adresse au relecteur, en français, une ou deux phrases, sans formule de politesse.
- `testsAdjusted` : tests ajoutés ou modifiés, avec les critères qu'ils prouvent.
