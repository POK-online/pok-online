# POK Online — serveur de démarrage

Commande de démarrage : `npm start`

- `GET /health` : état du serveur.
- `POST /api/rooms` avec `{"name":"Joueur 1"}` : crée un salon.
- `POST /api/rooms/CODE/join` avec `{"name":"Joueur 2"}` : rejoint un salon.
- `GET /api/rooms/CODE` : liste publique des joueurs.
- WebSocket : `/ws?code=CODE`.

## Important
Ceci est uniquement le socle technique. Les salons sont stockés en mémoire et disparaissent au redémarrage ou à la mise en veille. Les règles POK, les cartes, les coups et la sauvegarde durable ne sont pas encore implémentés. Ne pas utiliser pour une vraie partie.
