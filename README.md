# Ma Broderie (iPad)

Suivi de broderie case par case, en web app hors ligne.

- **Importer un projet** : modèle PDF, SVG ou image. La grille de cases est détectée, puis
  le modèle est recalé sur une grille interne (colonnes × lignes) : chaque case devient un
  carré d'une seule couleur, la couleur à broder.
- **Toucher une case** = point brodé : elle devient rouge (croix blanche quand on zoome).
  Un nouveau tap l'annule. Bouton ↶ pour annuler le dernier geste.
- Un doigt déplace, deux doigts zooment ; aucun tap n'est compté pendant un zoom.
- Projets illimités, enregistrés sur l'appareil (IndexedDB), pas de compte.

**Installer sur iPad :** ouvrir le site dans **Safari**, bouton Partager,
puis **« Sur l'écran d'accueil »**. L'appli fonctionne ensuite hors ligne.

pdf.js © Mozilla (Apache 2.0).
