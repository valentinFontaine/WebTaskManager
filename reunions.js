/**
 * Reunions d'Outlook dans les listes, le kanban et le graphe : masquees par defaut,
 * un bouton les montre. Le choix est commun aux pages (localStorage).
 *
 * Une reunion est une tache qui porte `agendaId` (meme critere que le verrou du
 * serveur) ; un noeud du graphe porte `reunion`, calcule par le serveur.
 */
const Reunions = (() => {
    const CLE = 'wtm-reunions-visibles';
    let choix = null; // si le stockage est refuse, le choix vaut pour la page

    const estReunion = tache => !!(tache && (tache.agendaId || tache.reunion));

    function visibles() {
        if (choix !== null) return choix;
        try {
            return localStorage.getItem(CLE) === '1';
        } catch (e) {
            return false;
        }
    }

    const filtrer = liste => visibles() ? liste : liste.filter(t => !estReunion(t));

    /** Pose le bouton dans `conteneur` ; `redessiner` est appele a chaque bascule.
     * Rend `maj(nombre)`, a appeler a chaque rendu avec le nombre de reunions. */
    function bouton(conteneur, redessiner, classe) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'reunions-btn';
        btn.className = classe || '';
        btn.hidden = true;
        conteneur.appendChild(btn);
        btn.addEventListener('click', () => {
            choix = !visibles();
            try {
                localStorage.setItem(CLE, choix ? '1' : '0');
            } catch (e) { /* stockage indisponible */ }
            redessiner();
        });
        return nombre => {
            btn.hidden = nombre === 0;
            btn.setAttribute('aria-pressed', String(visibles()));
            btn.textContent = `${visibles() ? 'Masquer' : 'Afficher'} les réunions (${nombre})`;
        };
    }

    return { estReunion, filtrer, bouton };
})();
