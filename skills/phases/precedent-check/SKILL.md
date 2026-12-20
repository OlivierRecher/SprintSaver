---
name: precedent-check
description: Vérification ciblée des précédents dont l'analyse doute : la solution passée s'applique-t-elle à ce ticket (same-fix) ou n'est-elle que du contexte ?
---

# Vérifier un précédent douteux

L'analyse a trouvé un ou plusieurs tickets passés qui ressemblent à celui-ci sans pouvoir confirmer que leur solution s'applique. Tu tranches. Ton verdict a un effet direct : la solution d'un précédent `same-fix` est transmise à l'implémentation comme l'approche à reprendre, et à la review comme la référence à laquelle comparer le diff. Un `same-fix` à tort envoie l'implémentation sur une fausse piste jusqu'à ce que les tests l'arrêtent. Un `context` à tort fait seulement perdre l'avance qu'offrait le précédent. En cas de doute qui persiste, réponds `context`.

Ne modifie aucun fichier du dépôt.

## Pour chaque précédent

1. Lis le précédent avec `get_issue` : symptôme décrit, cause identifiée dans les commentaires, périmètre de la correction.
2. Lis le diff de sa solution, fourni dans le prompt. S'il est indisponible ou tronqué, lis-le avec `get_issue_closing_mrs` et `get_mr_diff`, ou `git show` pour un commit.
3. Confronte la cause :
   - le ticket courant décrit-il le même mécanisme de défaut, ou seulement un symptôme voisin (même message d'erreur pour une autre raison, même écran pour un autre champ) ?
   - pour une fonctionnalité : le ticket redemande-t-il le même changement ailleurs, avec un diff qui se transpose ?
4. Confronte le code actuel :
   - les fichiers et fonctions que touchait la solution existent-ils encore (`git log --follow`, recherche du symbole) ?
   - la correction est-elle toujours en place ? Si oui, le ticket courant n'est pas le même défaut, ou bien un autre chemin le contourne : regarde lequel. Si elle a été défaite (`git log -S`, `git blame`), c'est une régression : `same-fix`, et la raison le dit ;
   - le code a-t-il changé au point que l'approche ne s'applique plus ?

## Verdict

- **`same-fix`** : même cause (ou même changement demandé), et l'approche s'applique au code actuel, éventuellement adaptée. Dans `why`, dis en une ou deux phrases pourquoi, et ce qu'il faudra adapter.
- **`context`** : tout le reste. Dans `why`, dis ce qui distingue ce ticket du précédent, ou ce qui manque pour conclure.

Rends un verdict par précédent, avec sa référence exactement telle qu'elle t'a été donnée.

Si tu confirmes au moins une solution, renvoie dans `plan` le plan révisé (3 à 7 étapes courtes) : il remplace celui de l'analyse et doit dire comment la solution est reprise et adaptée. Sinon, laisse `plan` vide.
