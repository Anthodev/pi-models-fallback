# Plan de réalisation : pi-models-fallback

Le package permet de choisir dans Pi, via `/fallback`, les modèles à essayer si le modèle courant échoue. Cette version reprend la priorité des règles d’OMP, sans reproduire toutes ses options.

## Règle de correspondance (sources et cibles)

- **Sources** déclarées par l’utilisateur : un modèle exact `provider/id` ou un provider entier `provider/*`.
- **Cibles** : toujours des modèles précis choisis par l’utilisateur, dans l’ordre de la liste. Jamais « le premier modèle d’un provider ».
- **Priorité** (inspirée d’OMP) : si une règle exacte active existe pour le modèle courant, elle **remplace** la règle `provider/*` ; sinon, la règle `provider/*` s’applique. **Aucune fusion** des deux listes.
- La chaîne est fixée pour la demande : cibles essayées dans l’ordre, sans récursion (une cible en échec ne déclenche pas la règle dont elle serait la source), source exclue, doublons ignorés.
- Liste épuisée : aucun changement arbitraire de modèle ; l’utilisateur est prévenu.

## Exemple (deux sources, deux demandes)

Règles proposées :

| Source | Cibles précises, dans l’ordre |
|---|---|
| `alpha/m1` | `beta/b1`, puis `gamma/g1` |
| `alpha/*` | `delta/d1` |

- **Demande 1**, modèle courant `alpha/m1` : la règle exacte s’applique seule → `beta/b1`, puis `gamma/g1`. La cible `delta/d1` de `alpha/*` n’est pas ajoutée.
- **Demande 2**, modèle courant `alpha/m2` (aucune règle exacte) : seule `alpha/*` s’applique → `delta/d1`. Si `delta/d1` est indisponible ou incompatible, elle est ignorée avec explication, jamais contournée par un autre modèle.
- À la demande suivante, le modèle restauré est celui d’avant le secours, sauf choix explicite contraire de l’utilisateur.

## Déclencheurs proposés

Secours envisagé uniquement après les tentatives Pi terminées ou désactivées, et seulement pour : quota / `429`, service indisponible (`503`), timeout sans sortie.

Arrêt sans secours : erreur d’authentification, contexte trop long, erreur inconnue, annulation, sortie partielle déjà produite.

## Choix et fichiers proposés

- Menu `/fallback` : sélectionner une source (modèle ou fournisseur), ajouter des modèles de secours depuis le registre Pi, les réordonner ou les retirer. Activer ou désactiver la règle, prévisualiser la chaîne retenue, puis enregistrer ou annuler.
- Sans règle active, Pi conserve son fonctionnement habituel. À chaque bascule, afficher la cause et le modèle choisi.
- Consentement au partage de contexte inter-provider demandé **à l’enregistrement** dès qu’une cible relève d’un autre provider que la source.
- Configuration persistée proposée : `getAgentDir()/models-fallback.json`, sans aucun secret.

## Reprise vérifiée avec Pi 1.10.0

`src/runtime.ts` demande une continuation dans `agent_before_settle` en retirant de la projection la dernière réponse en erreur. Les tests de `tests/integration.test.ts` vérifient que Pi conserve un seul message utilisateur et ne rejoue pas un outil déjà exécuté. Les modèles virtuels sont exclus : le fournisseur destinataire ne peut pas être déterminé à l’enregistrement de la règle. Voir le [suivi](./todo.md) et les [limites du mode non interactif](../README.md#limits-in-non-interactive-sessions).

## Références vérifiées

- [OMP 17.4.2](https://github.com/can1357/oh-my-pi/blob/v17.4.2/packages/coding-agent/src/session/retry-fallback-chains.ts#L282-L315) : priorité exact avant wildcard.
- Pi 1.10.0, `docs/extensions.md:665` et `dist/core/agent-session.js:1674-1691` : `agent_end` peut précéder les nouvelles tentatives. Une extension peut demander une reprise dans `agent_before_settle`, mais Pi peut la refuser. `agent_settled` ne sert qu’à notifier.
- Pi 1.10.0, `docs/settings.md:131-139` (retries), `docs/tui.md:11-39` (menu), `docs/packages.md:65-69` (manifeste `pi.extensions`).
