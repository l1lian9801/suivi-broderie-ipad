# Ma Broderie (iPad)

Suivi de broderie case par case, en web app hors ligne.

- **Importer un projet** : modèle PDF, SVG ou image. La grille de cases est détectée
  (position de chaque ligne) ; le modèle d'origine est gardé avec ses symboles et
  re-dessiné net à chaque zoom (PDF et SVG sont vectoriels).
- **Toucher une case** = point brodé : elle se remplit de rouge, grille noire par-dessus.
  Un nouveau tap l'annule. Bouton ↶ pour annuler le dernier geste.
- Un doigt déplace, deux doigts zooment ; aucun tap n'est compté pendant un zoom.
- Projets illimités, enregistrés sur l'appareil (IndexedDB), pas de compte.

**Installer sur iPad :** ouvrir le site dans **Safari**, bouton Partager,
puis **« Sur l'écran d'accueil »**. L'appli fonctionne ensuite hors ligne.

pdf.js © Mozilla (Apache 2.0).
