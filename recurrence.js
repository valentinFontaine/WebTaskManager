/**
 * Occurrence d'une tâche récurrente : demander si l'action vaut pour elle seule ou pour toutes.
 *
 * La question se pose ici, avant l'appel : le serveur ne peut pas répondre à celle de
 * Taskwarrior (incident du 2026-12-29, test_recurrence.py). La portée part dans la requête.
 */
const Recurrence = (() => {
    const TEXTES = {
        delete: {
            titre: 'Supprimer une tâche récurrente',
            occurrence: 'Cette occurrence seulement',
            toutes: 'Toutes, et arrêter la récurrence',
            note: '« Toutes » supprime les occurrences en attente et n’en crée plus.',
        },
        modify: {
            titre: 'Modifier une tâche récurrente',
            occurrence: 'Cette occurrence seulement',
            toutes: 'Toutes les occurrences',
            note: '« Toutes » vaut aussi pour les prochaines. Les dates ne changent que pour celle-ci.',
        },
    };

    const STYLE = `
        dialog.portee-recurrence { max-width: 460px; padding: 24px; border: 1px solid #ccc;
            border-radius: 8px; background: white; color: #333; font: inherit; }
        dialog.portee-recurrence::backdrop { background: rgba(0, 0, 0, .5); }
        .portee-recurrence h2 { margin: 0 0 12px; font-size: 1.2rem; }
        .portee-recurrence p { margin: 0 0 12px; overflow-wrap: anywhere; }
        .portee-recurrence .portee-note { color: #666; font-size: .9rem; }
        .portee-recurrence form { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0; }
        .portee-recurrence button { padding: 10px 14px; border: 1px solid #bbb; border-radius: 6px;
            background: #f5f5f5; color: #333; font: inherit; cursor: pointer; }
        .portee-recurrence button:focus-visible { outline: 3px solid #3498db; outline-offset: 1px; }
        .portee-recurrence button.portee-danger { border-color: #a93226; background: #c0392b; color: white; }`;

    function estOccurrence(tache) {
        return Boolean(tache && tache.parent);
    }

    /** Rend 'occurrence', 'toutes', ou null si l'utilisateur annule. */
    function demanderPortee(action, tache) {
        const textes = TEXTES[action];
        if (!document.getElementById('portee-recurrence-style')) {
            const style = document.createElement('style');
            style.id = 'portee-recurrence-style';
            style.textContent = STYLE;
            document.head.append(style);
        }
        const boite = document.createElement('dialog');
        boite.className = 'portee-recurrence';
        boite.innerHTML = `
            <h2></h2>
            <p><strong></strong></p>
            <p class="portee-note"></p>
            <form method="dialog">
                <button value="occurrence"></button>
                <button value="toutes"></button>
                <button value="annuler" autofocus>Annuler</button>
            </form>`;
        boite.querySelector('h2').textContent = textes.titre;
        boite.querySelector('strong').textContent = tache.description || '';
        boite.querySelector('.portee-note').textContent = textes.note;
        boite.querySelector('[value="occurrence"]').textContent = textes.occurrence;
        const toutes = boite.querySelector('[value="toutes"]');
        toutes.textContent = textes.toutes;
        toutes.classList.toggle('portee-danger', action === 'delete');
        // Échap ne ferme que la question, pas l'éditeur resté ouvert dessous.
        boite.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
        document.body.append(boite);
        return new Promise((resolve) => {
            boite.addEventListener('close', () => {
                boite.remove();
                resolve(['occurrence', 'toutes'].includes(boite.returnValue) ? boite.returnValue : null);
            });
            boite.showModal();
        });
    }

    /** Toute la série a changé : les écrans qui gardent leurs tâches en mémoire relisent. */
    function signalerSerie() {
        document.dispatchEvent(new CustomEvent('tw-serie-changee'));
    }

    return { estOccurrence, demanderPortee, signalerSerie };
})();
