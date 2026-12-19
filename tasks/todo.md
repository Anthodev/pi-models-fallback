# Suivi de réalisation : pi-models-fallback

Plan : [`plan.md`](./plan.md).

- [x] **T1 Faisabilité de la reprise** — Simuler une erreur avec les tentatives natives activées puis désactivées. Vérifier qu’un seul message utilisateur est enregistré, qu’un outil déjà exécuté ne l’est pas deux fois et qu’une annulation ou une sortie partielle bloque la bascule. Si Pi refuse la reprise, suspendre la suite pour arbitrage.
- [x] **T2 Correspondance des règles** — Critère : source exacte active remplace `provider/*`, sinon `provider/*` seul, aucune fusion ; cibles précises dans l’ordre, source exclue, sans récursion. Test : cas exact, wildcard seul, doublons, liste épuisée sans changement arbitraire. Dépendance : T1.
- [x] **T3 Configuration persistée** — Critère : `getAgentDir()/models-fallback.json` proposé, sans secret, cibles validées au registre Pi, consentement inter-provider à l’enregistrement. Test : relecture après redémarrage, entrées invalides rejetées. Dépendance : T2.
- [x] **T4 Menu `/fallback`** — Critère : liste, ajout, réordonnancement, retrait, activation/désactivation, aperçu de la seule règle retenue, enregistrer/annuler. Test : parcours complet au clavier, annulation sans écriture. Dépendance : T3.
- [x] **T5 Éligibilité et cibles ignorées** — Critère : secours seulement pour quota/429, 503, timeout sans sortie après tentatives Pi finies/désactivées ; jamais pour auth, contexte trop long, erreur inconnue, annulation, sortie partielle ; cible indisponible/incompatible ignorée avec explication, sans contourner la règle. Test : chaque cas en simulé. Dépendance : T1, T2.
- [x] **T6 Bascule et restauration** — Appliquer la règle enregistrée, signaler chaque bascule et l’épuisement de la liste. Simuler deux demandes successives pour vérifier le retour au modèle initial sauf choix explicite et l’absence de rejeu. Dépendances : T3, T5.
- [x] **T7 Tests simulés** — Critère : T2, T3, T5, T6 couverts, suite rejouable. Test : exécution complète sans réseau non maîtrisé. Dépendance : T2 (dès disponible), puis T6.
- [x] **T8 Installation et test interactif** — Déclarer l’extension dans `package.json` via `pi.extensions`. Installer le package local dans un environnement Pi isolé, configurer les deux règles de l’exemple au clavier, redémarrer puis simuler les pannes et vérifier le modèle restauré. Dépendances : T4, T6, T7.
