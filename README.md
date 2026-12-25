# POK Online — phase 2

## Déploiement Velixir
Le dépôt doit contenir à sa racine `index.js`, `package.json` et le dossier `public/`.
Le démarrage est `npm start`. Aucun dossier `apps/web` à renseigner dans Velixir.

## Fonctions incluses
- Page d'accueil mobile en français.
- Création d'un salon avec code d'invitation à 6 caractères.
- Rejoindre un salon avec son code.
- Lobby affichant les joueurs et les places (4 maximum).
- Mise à jour en temps réel du lobby par WebSocket.
- `GET /health` pour vérifier que le serveur fonctionne.

## Limites de cette phase
- Les salons sont conservés en mémoire : ils disparaissent si le serveur redémarre ou se met en veille.
- Il n'y a pas encore de plateau, de cartes, de coups ni de mains privées.
- Cette phase n'est pas encore une version de jeu complète.
