/**
 * Vue d'ensemble : ou en sont les projets, chemin critique, qui a la main.
 *
 * Tout est calcule par GET /api/vue-ensemble (vue_ensemble.py) ; cette page
 * affiche. Contrat : tests/vue-ensemble.spec.js.
 */
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const JOUR = 86400000;
    const DELAI_CURSEUR = 150;

    let champProjets = null;
    let cible = '';          // choisie a la main ; vide : la plus tardive
    let essai = null;        // { uuid, nom, jours|null, finAvant } : « et si »
    let derniere = null;     // derniere reponse affichee
    let requete = 0;
    let minuterie = null;

    // ----- Petits outils -----

    function el(balise, classe, texte) {
        const e = document.createElement(balise);
        if (classe) e.className = classe;
        if (texte !== undefined) e.textContent = texte;
        return e;
    }

    // Dates 'AAAA-MM-JJ' deja locales : lues et affichees en UTC, sans decalage.
    const jourUtc = (iso) => new Date(iso + 'T00:00:00Z');
    const dateLongue = (iso) => jourUtc(iso).toLocaleDateString('fr-FR',
        { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const dateCourte = (iso) => jourUtc(iso).toLocaleDateString('fr-FR',
        { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const ecart = (a, b) => Math.round((jourUtc(b) - jourUtc(a)) / JOUR);

    const nombre = (n) => Math.round(n).toLocaleString('fr-FR');
    const pluriel = (n, mot) => `${nombre(n)} ${mot}${n > 1 ? 's' : ''}`;
    const jours = (n) => (n > 0 && n < 1 ? 'moins de 1 j' : `${Math.round(n)} j`);
    const delai = (e) => (e.sans_duree && !e.essai ? 'sans durée' : jours(e.jours));

    function minutes(n) {
        if (n === null) return 'sans durée';
        const total = Math.round(n);
        if (total < 60) return `${total} min`;
        const reste = total % 60;
        return `${Math.floor(total / 60)} h${reste ? ' ' + String(reste).padStart(2, '0') : ''}`;
    }

    // ----- Chargement -----

    function url() {
        const p = new URLSearchParams();
        champProjets.selection().forEach((nom) => p.append('projet', nom));
        const contexte = window.twNav ? window.twNav.getState().context : '';
        if (contexte) p.set('context', contexte);
        // Pendant un essai, la cible est figee : la plus tardive pourrait changer.
        const visee = cible || (essai && derniere && derniere.cible ? derniere.cible.uuid : '');
        if (visee) p.set('cible', visee);
        if (essai && essai.jours !== null) p.set('essai', `${essai.uuid}:${essai.jours}`);
        const q = p.toString();
        return '/api/vue-ensemble' + (q ? '?' + q : '');
    }

    async function charger() {
        clearTimeout(minuterie);
        const moi = ++requete;
        try {
            const r = await fetch(url());
            const corps = await r.json().catch(() => ({}));
            if (moi !== requete) return;
            if (!r.ok) throw new Error(typeof corps.detail === 'string' ? corps.detail : `Erreur ${r.status}`);
            afficher(corps);
            derniere = corps;
            $('vue-erreur').hidden = true;
        } catch (e) {
            if (moi !== requete) return;
            $('vue-erreur').textContent = `Vue d'ensemble indisponible. ${e.message}`;
            $('vue-erreur').hidden = false;
            $('vue-contenu').hidden = true;
            $('vue-vide').hidden = true;
        }
    }

    // Le perimetre change : la cible et l'essai de l'ancien n'ont plus de sens.
    function repartir() {
        cible = '';
        essai = null;
        charger();
    }

    // ----- Affichage -----

    function afficher(v) {
        const vide = !v.indicateurs.restantes && !v.projets.length;
        $('vue-date').textContent = `au ${dateLongue(v.date)}`;
        $('vue-vide').hidden = !vide;
        $('vue-contenu').hidden = vide;
        afficherCibles(v);
        if (vide) return;
        afficherIndicateurs(v);
        afficherProjets(v.projets);
        afficherFrise(v);
        afficherEssai(v);
        afficherListes(v);
        afficherLimites(v);
    }

    function afficherCibles(v) {
        const select = $('vue-cible');
        select.textContent = '';
        const groupes = [['Fins de chaîne', v.cibles.filter((c) => c.finale)],
                         ['Étapes', v.cibles.filter((c) => !c.finale)]];
        for (const [titre, liste] of groupes) {
            if (!liste.length) continue;
            const g = document.createElement('optgroup');
            g.label = titre;
            for (const c of liste) {
                const projet = c.project ? ` (${c.project})` : '';
                g.appendChild(new Option(`${c.description}${projet}, ${dateCourte(c.date_fin)}`, c.uuid));
            }
            select.appendChild(g);
        }
        select.disabled = !v.cibles.length;
        if (v.cible) select.value = v.cible.uuid;
    }

    function carte(id, titre, valeur, detail, alerte) {
        const c = $(id);
        c.textContent = '';
        c.append(el('span', '', titre), el('b', '', valeur), el('span', alerte ? 'vue-alerte' : '', detail));
    }

    function afficherIndicateurs(v) {
        const i = v.indicateurs, c = v.cible;
        if (c) {
            carte('vue-fin', `${c.description}, au plus tôt`, dateLongue(c.date_fin),
                c.due ? `échéance : ${dateLongue(c.due)}` : 'sans échéance', c.due && c.date_fin > c.due);
        } else {
            carte('vue-fin', 'Fin au plus tôt', '?', 'aucune tâche datable');
        }
        carte('vue-reste', 'Tâches restantes', nombre(i.restantes),
            `${nombre(i.faites)} terminées, ${nombre(i.heures)} h de mon travail`);
        carte('vue-depassees', 'Échéances dépassées', `${nombre(i.depassees)} sur ${nombre(i.datees)}`, 'tâches datées');
        carte('vue-intenables', 'Dates qui ne peuvent pas tenir', nombre(i.intenables), 'à venir, trop tôt');
    }

    function afficherProjets(projets) {
        const zone = $('vue-projets');
        zone.textContent = '';
        const max = Math.max(1, ...projets.map((p) => p.faites + p.restantes));
        for (const p of projets) {
            const ligne = el('div', 'vue-projet');
            const nom = p.nom ? p.nom + (p.direct ? ' (direct)' : '') : 'Sans projet';
            const barre = el('div', 'vue-projet-barre');
            barre.style.width = `${(p.faites + p.restantes) / max * 100}%`;
            for (const [classe, n, mot] of [['vue-fait', p.faites, 'terminées'], ['vue-restant', p.restantes, 'restantes']]) {
                if (!n) continue;
                const part = el('div', classe);
                part.style.flex = `${n} 1 0`;
                part.title = `${n} ${mot}`;
                barre.appendChild(part);
            }
            const details = [];
            if (p.date_fin) details.push(`fin au plus tôt : ${dateLongue(p.date_fin)}`);
            if (p.depassees) details.push(`échéances dépassées : ${p.depassees}`);
            if (p.sans_duree) details.push(`sans durée : ${p.sans_duree}`);
            ligne.title = details.join('\n');
            ligne.append(el('span', 'vue-projet-nom', nom), barre,
                el('span', 'vue-projet-texte', `reste ${nombre(p.restantes)}, dont ${nombre(p.heures)} h moi`));
            zone.appendChild(ligne);
        }
    }

    // Graduations a pas rond, six au plus.
    const pasAxe = (total) =>
        [1, 2, 7, 14, 28, 56, 91, 182, 364].find((p) => total / p <= 6) || Math.ceil(total / 6);

    function ligneFrise(nom, detail) {
        const ligne = el('div', 'vue-ligne');
        const titre = el('div', 'vue-ligne-nom', nom);
        if (detail) titre.appendChild(el('small', '', detail));
        const piste = el('div', 'vue-piste');
        ligne.append(titre, piste);
        return { ligne, piste };
    }

    function afficherFrise(v) {
        const zone = $('vue-frise');
        zone.textContent = '';
        $('vue-legende-echeance').hidden = true;
        if (!v.cible || !v.critique.length) {
            zone.appendChild(el('p', 'vue-note', 'Aucune tâche datable dans ce périmètre.'));
            return;
        }

        const echeance = v.cible.due ? ecart(v.date, v.cible.due) : null;
        const total = Math.max(1, v.cible.fin, echeance || 0) * 1.02;
        const pct = (x) => `${x / total * 100}%`;
        $('vue-legende-echeance').hidden = echeance === null || echeance < 0;

        function barre(e) {
            const b = el('button', 'vue-barre');
            b.type = 'button';
            b.dataset.genre = e.genre;
            const large = e.jours / total > 0.07;
            if (large) b.textContent = e.qui;
            b.classList.toggle('etroite', !large);
            b.classList.toggle('choisie', !!essai && essai.uuid === e.uuid);
            b.style.left = pct(e.debut);
            b.style.width = pct(e.jours);
            b.title = `${e.description}\n${e.qui}, ${delai(e)}\n${dateLongue(e.date_debut)} → ${dateLongue(e.date_fin)}`;
            b.setAttribute('aria-label', b.title.replace(/\n/g, ', '));
            b.addEventListener('click', () => choisirEssai(e));
            return b;
        }
        function ajouter({ ligne, piste }, etapes, critique) {
            ligne.dataset.critique = critique ? '1' : '0';
            etapes.forEach((e) => piste.appendChild(barre(e)));
            if (echeance !== null && echeance >= 0) {
                const m = el('div', 'vue-echeance');
                m.style.left = pct(echeance);
                piste.appendChild(m);
            }
            zone.appendChild(ligne);
            return ligne;
        }

        const axe = ligneFrise('', '');
        axe.ligne.classList.add('vue-axe');
        for (let j = 0, pas = pasAxe(total); j < total * 0.93; j += pas) {
            const iso = new Date(jourUtc(v.date).getTime() + j * JOUR).toISOString().slice(0, 10);
            const g = el('span', 'vue-graduation', dateCourte(iso));
            g.style.left = pct(j);
            axe.piste.appendChild(g);
        }
        zone.appendChild(axe.ligne);

        for (const e of v.critique) {
            ajouter(ligneFrise(e.description, `${e.qui}, ${delai(e)}, fin ${dateCourte(e.date_fin)}`), [e], true);
        }
        if (v.branches.length) {
            zone.appendChild(el('p', 'vue-sous-titre', 'En parallèle, avec leur marge avant de devenir critiques'));
        }
        for (const b of v.branches) {
            const principale = b.etapes.reduce((a, e) => (e.jours > a.jours ? e : a));
            const suite = b.etapes.length > 1 ? `${b.etapes.length} étapes, ` : '';
            ajouter(ligneFrise(principale.description, `${suite}marge ${Math.floor(b.marge)} j`), b.etapes, false)
                .title = `Rejoint « ${b.vers_description} »`;
        }
    }

    // ----- « Et si » -----

    function choisirEssai(e) {
        // Changer d'etape abandonne l'essai precedent : la fin de reference reste la vraie.
        const enCours = !!essai && essai.jours !== null;
        if (enCours && essai.uuid === e.uuid) return;
        essai = {
            uuid: e.uuid, nom: e.description, jours: null,
            finAvant: enCours ? essai.finAvant : derniere.cible.date_fin,
        };
        const curseur = $('vue-essai-jours');
        const depart = Math.round(e.jours);
        curseur.max = String(Math.max(14, depart * 2));
        curseur.value = String(depart);
        if (enCours) {
            charger();
        } else {
            afficherFrise(derniere);
            afficherEssai(derniere);
        }
    }

    function afficherEssai(v) {
        $('vue-essai').hidden = !essai;
        if (!essai) return;
        $('vue-essai-nom').textContent = essai.nom;
        $('vue-essai-valeur').textContent = `${$('vue-essai-jours').value} j`;
        const effet = $('vue-essai-effet');
        if (essai.jours === null || !v.cible) { effet.textContent = ''; return; }
        const gain = ecart(v.cible.date_fin, essai.finAvant);
        const fin = `« ${v.cible.description} » au plus tôt le ${dateLongue(v.cible.date_fin)}`;
        const suite = gain === 0 ? 'aucun changement.' : `${Math.abs(gain)} j plus ${gain > 0 ? 'tôt' : 'tard'}.`;
        const critique = v.critique.some((e) => e.uuid === essai.uuid);
        effet.textContent = `${fin} : ${suite}${critique ? '' : ' Cette étape n\'est pas sur le chemin critique.'}`;
    }

    // ----- Listes -----

    function remplir(id, elements, rien, colonnes) {
        const ul = $(id);
        ul.textContent = '';
        if (!elements.length) ul.appendChild(el('li', 'vue-rien', rien));
        for (const x of elements) {
            const [gauche, droite] = colonnes(x);
            const li = el('li');
            const milieu = el('span', '', x.description);
            if (x.project) milieu.appendChild(el('small', '', x.project));
            li.append(el('strong', '', gauche), milieu, el('span', 'vue-droite', droite));
            ul.appendChild(li);
        }
    }

    function afficherListes(v) {
        remplir('vue-en-main', v.en_main, 'Aucun tiers n\'a la main, aucune tâche commencée.', (x) => {
            const notes = [delai(x)];
            if (x.commencee) notes.push('commencée');
            if (x.critique) notes.push('critique');
            return [x.qui, notes.join(', ')];
        });
        remplir('vue-debloquent', v.debloquent, 'Aucune de mes tâches prêtes n\'en retient d\'autres.', (x) =>
            [minutes(x.minutes), `${pluriel(x.nombre, 'tâche')} derrière${x.critique ? ', critique' : ''}`]);
        remplir('vue-liste-intenables', v.intenables, 'Aucune.', (x) =>
            [`${Math.ceil(x.retard)} j trop tôt`,
                `voulu le ${dateLongue(x.date_voulue)}, possible le ${dateLongue(x.date_possible)}`]);
    }

    function afficherLimites(v) {
        const notes = ['Dates au plus tôt : sans congés, ni réunions, ni partage de mon temps entre projets '
            + '(6 h utiles par jour ouvré). Les délais des tiers sont des estimations.'];
        const sans = v.indicateurs.sans_duree;
        if (sans) notes.push(`${pluriel(sans, 'tâche')} sans durée, comptées pour zéro : la réalité sera plus longue.`);
        if (v.non_ordonnees) {
            notes.push(`${pluriel(v.non_ordonnees, 'tâche')} prises dans une boucle de dépendances, ou derrière elle : non datées.`);
        }
        $('vue-limites').textContent = notes.join(' ');
    }

    // ----- Demarrage -----

    champProjets = ChampProjets.creer({
        champ: $('vue-projets-saisie'),
        puces: $('vue-projets-puces'),
        suggestions: $('vue-projets-suggestions'),
        cleStockage: 'vue-ensemble-projets',
        onChange: repartir,
    });
    $('vue-cible').addEventListener('change', (e) => { cible = e.target.value; essai = null; charger(); });
    $('vue-essai-jours').addEventListener('input', (e) => {
        if (!essai) return;
        essai.jours = Number(e.target.value);
        $('vue-essai-valeur').textContent = `${essai.jours} j`;
        clearTimeout(minuterie);
        minuterie = setTimeout(charger, DELAI_CURSEUR);
    });
    $('vue-essai-annuler').addEventListener('click', () => { essai = null; charger(); });
    document.addEventListener('tw-filter-change', (e) => { if (!e.detail || !e.detail.clientOnly) repartir(); });
    document.addEventListener('tw-task-added', () => charger());
    charger();
})();
