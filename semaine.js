// Page Objectifs : la semaine type. On y pose ses blocs (travail, temps perso) et les
// créneaux de ses objectifs, et on lit si l'ensemble tient. Contrat : tests/semaine-type.spec.js.
//
// Une SOURCE est un bloc ou un objectif : {type, uuid, nom, genre, creneaux}. Les créneaux
// sont en minutes ici ({jour, debut, fin}), en « HH:MM » dans l'API.
// goals.js lit /api/goals et le passe par l'événement `objectifs:charges`.
(function () {
    'use strict';

    const { JOURS, minutes, heure, dateTw, couleurs, ranger, CANAL } = window.semaineCommun;
    const NOMS_JOURS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
    const GENRES = { pro: 'Travail', perso: 'Perso' };
    const PAS = 15;               // minutes, aimantation
    const PX_HEURE = 32;
    const SEMAINE_MS = 7 * 24 * 3600 * 1000;

    const $ = (id) => document.getElementById(id);
    const canal = window.BroadcastChannel ? new BroadcastChannel(CANAL) : null;

    let blocs = [];
    let objectifs = [];
    let modele = [];
    let blocsCharges = false, objectifsCharges = false;
    let armee = null;             // source que dessiner prolonge
    let geste = null;             // glisser en cours
    let debutGrille = 6 * 60;
    let annulation = null, minuterie = null;

    // La barre de navigation reste collée en haut : ce qui passe dessous est caché.
    const hauteurNav = () => ($('tw-nav-bar') ? $('tw-nav-bar').offsetHeight : 0);

    const cloner = (creneaux) => creneaux.map((c) => ({ ...c }));
    const depuisApi = (creneaux) => (creneaux || []).map((c) => (
        { jour: c.jour, debut: minutes(c.debut), fin: minutes(c.fin) }));
    const versApi = (creneaux) => creneaux.map((c) => (
        { jour: c.jour, debut: heure(c.debut), fin: heure(c.fin) }));

    function creer(balise, props = {}, ...enfants) {
        const el = document.createElement(balise);
        const { data, ...reste } = props;
        Object.assign(el, reste);
        Object.assign(el.dataset, data || {});
        if (balise === 'button') el.type = 'button';
        el.append(...enfants);
        return el;
    }

    function duree(min) {
        const m = Math.round(min);
        if (m < 60) return `${m} min`;
        return `${Math.floor(m / 60)} h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''}`;
    }

    // Horaire affiché : 24:00 se lit mieux que le 23:59 stocké.
    const lisible = (min) => (min >= 1440 ? '24:00' : heure(min));

    // Même source : ce qui se chevauche fusionne (l'API refuse les chevauchements).
    function fusionner(creneaux) {
        const sortie = [];
        for (const jour of JOURS) {
            const duJour = creneaux.filter((c) => c.jour === jour).sort((a, b) => a.debut - b.debut);
            let dernier = null;
            for (const c of duJour) {
                if (dernier && c.debut < dernier.fin) dernier.fin = Math.max(dernier.fin, c.fin);
                else sortie.push(dernier = { ...c });
            }
        }
        return sortie;
    }

    // ── Enregistrement : immédiat, une écriture à la fois ────────────────────
    const enAttente = new Set();
    let enCours = null;
    const occupee = (s) => s === enCours || enAttente.has(s);
    const etat = (s) => ({ nom: s.nom, genre: s.genre, creneaux: cloner(s.creneaux), retiree: !!s.retiree });

    async function appeler(url, methode, corps) {
        const r = await fetch(url, {
            method: methode,
            headers: corps ? { 'Content-Type': 'application/json' } : {},
            body: corps ? JSON.stringify(corps) : undefined,
        });
        let rendu = null;
        try { rendu = await r.json(); } catch { /* corps non JSON */ }
        if (!r.ok) {
            const d = rendu && rendu.detail;
            throw new Error(d && Array.isArray(d.erreurs) ? d.erreurs.join(' ')
                : typeof d === 'string' ? d : `erreur du serveur (HTTP ${r.status})`);
        }
        return rendu;
    }

    async function envoyer(s) {
        const creneaux = versApi(s.creneaux);
        if (s.type === 'objectif') {
            const { phrase, nature, cible, tolerance, debut, fin, projet, tags } = s.fiche;
            await appeler(`/api/goals/${encodeURIComponent(s.uuid)}`, 'PUT',
                { phrase, nature, cible, tolerance, debut, fin, projet, tags, creneaux });
        } else if (s.retiree) {
            if (s.uuid) await appeler(`/api/blocs/${encodeURIComponent(s.uuid)}`, 'DELETE');
            s.uuid = null;        // « Annuler » recréera le bloc
        } else {
            const corps = { nom: s.nom, genre: s.genre, creneaux };
            if (s.uuid) await appeler(`/api/blocs/${encodeURIComponent(s.uuid)}`, 'PUT', corps);
            else s.uuid = (await appeler('/api/blocs', 'POST', corps)).bloc.uuid;
        }
    }

    async function vider() {
        if (enCours) return;
        while (enAttente.size) {
            enCours = enAttente.values().next().value;
            enAttente.delete(enCours);
            const s = enCours, envoye = etat(s);
            majEtat();
            try {
                await envoyer(s);
                s.enregistre = envoye;
                if (canal) canal.postMessage('modifiee');
            } catch (e) {
                enAttente.delete(s);
                appliquer(s, s.enregistre || { ...envoye, retiree: true });
                cacherMessage();
                $('semaine-erreur').textContent = `« ${s.nom} » n'est pas enregistré : ${e.message}`;
            }
            enCours = null;
            dessinerTout();       // l'uuid d'un bloc neuf arrive ici
        }
        majEtat();
    }

    function majEtat() {
        $('semaine-etat').textContent = enCours || enAttente.size ? 'Enregistrement…' : '';
    }

    function appliquer(s, e) {
        Object.assign(s, { nom: e.nom, genre: e.genre, creneaux: cloner(e.creneaux), retiree: e.retiree });
        if (s.type === 'objectif') {
            // Même objet que la liste et le formulaire de goals.js : sans quoi enregistrer
            // le formulaire effacerait ce qui vient d'être posé.
            s.fiche.creneaux = versApi(s.creneaux);
            document.dispatchEvent(new CustomEvent('semaine:modifiee', { detail: s.fiche }));
        } else if (s.retiree) {
            blocs = blocs.filter((b) => b !== s);
            if (armee === s) armer(null);
        } else if (!blocs.includes(s)) {
            blocs.push(s);
        }
    }

    // Toute modification passe par ici : appliquée, dite avec « Annuler », enregistrée.
    function modifier(s, changement, message) {
        const avant = s.neuve ? { ...etat(s), retiree: true } : etat(s);
        delete s.neuve;
        const apres = { ...etat(s), ...changement };
        apres.creneaux = fusionner(apres.creneaux);
        if (JSON.stringify(avant) === JSON.stringify(apres)) { dessinerTout(); return; }
        $('semaine-erreur').textContent = '';
        appliquer(s, apres);
        enAttente.add(s);
        annoncer(message, () => {
            appliquer(s, avant);
            enAttente.add(s);
            fermerBulle();
            dessinerTout();
            vider();
        });
        dessinerTout();
        vider();
    }

    function annoncer(message, annuler) {
        annulation = annuler;
        $('semaine-message').replaceChildren(message + ' ', creer('button', {
            textContent: 'Annuler', className: 'semaine-lien',
            onclick: () => { const f = annulation; cacherMessage(); if (f) f(); },
        }));
        $('semaine-message').hidden = false;
        clearTimeout(minuterie);
        minuterie = setTimeout(cacherMessage, 15000);
    }
    function cacherMessage() { annulation = null; $('semaine-message').hidden = true; }

    const nouveauBloc = (nom, genre) => (
        { type: 'bloc', uuid: null, nom, genre, creneaux: [], neuve: true });

    function ajouter(s, creneau) {
        modifier(s, { creneaux: [...s.creneaux, creneau] },
            `« ${s.nom} » : ${NOMS_JOURS[JOURS.indexOf(creneau.jour)].toLowerCase()} `
            + `${lisible(creneau.debut)} – ${lisible(creneau.fin)}.`);
    }

    // ── Réalisme ─────────────────────────────────────────────────────────────
    const actifs = () => objectifs.filter((o) => {
        const fin = dateTw(o.fiche.fin);
        return !fin || fin > new Date();
    });

    const somme = (creneaux) => creneaux.reduce((t, c) => t + c.fin - c.debut, 0);

    // Une case par minute de la semaine.
    function masque(creneaux) {
        const m = new Uint8Array(7 * 1440);
        for (const c of creneaux) {
            const j = JOURS.indexOf(c.jour) * 1440;
            m.fill(1, j + c.debut, j + c.fin);
        }
        return m;
    }
    function compter(test) {
        let n = 0;
        for (let i = 0; i < 7 * 1440; i++) if (test(i)) n++;
        return n;
    }

    // Tag d'abord, sinon la racine du projet ; null si rien ne le dit.
    function genreObjectif(fiche) {
        const tags = fiche.tags || [];
        if (tags.includes('pro') !== tags.includes('perso')) return tags.includes('pro') ? 'pro' : 'perso';
        const racine = (fiche.projet || '').split('.')[0].toLowerCase();
        return GENRES[racine] ? racine : null;
    }

    // Ce que l'objectif demande par semaine, d'ici sa fin, contre ce qui est posé.
    function mesurer(o) {
        const f = o.fiche, debut = dateTw(f.debut), fin = dateTw(f.fin);
        const pose = somme(o.creneaux), n = o.creneaux.length;
        const m = { source: o, genre: o.genre, pose, manque: 0, besoin: null, notes: [] };
        if (!debut || !fin || (f.nature !== 'deliverable' && f.cible == null)) {
            m.texte = 'Fiche incomplète : impossible de dire si ça tient.';
            return m;
        }
        const semaines = Math.max(1, (fin - Math.max(new Date(), debut)) / SEMAINE_MS);
        const realise = (f.statut && f.statut.realise) || 0;
        if (f.nature === 'frequency') {
            const seances = Math.max(0, f.cible - realise) / semaines;
            const taille = n ? pose / n : 60;
            m.besoin = seances * taille;
            m.manque = Math.max(0, seances - n) * taille;
            m.texte = `${n} séance${n > 1 ? 's' : ''} posée${n > 1 ? 's' : ''} sur `
                + `${seances.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} par semaine`;
        } else {
            const reste = f.nature === 'time' ? Math.max(0, f.cible - realise)
                : (f.charge ? f.charge.minutes : 0);
            m.besoin = Math.round(reste / semaines / 5) * 5;
            m.manque = Math.max(0, m.besoin - pose);
            m.texte = `${duree(pose)} posé${pose >= 60 ? 'e' : ''}${pose >= 120 ? 's' : ''} sur `
                + `${duree(m.besoin)} par semaine`;
            if (f.charge && f.charge.sans_duree) {
                const k = f.charge.sans_duree;
                m.notes.push(`au moins : ${k} tâche${k > 1 ? 's' : ''} sans durée`);
                m.incertain = true;
            }
        }
        // Le besoin baisse d'heure en heure : quelques minutes ne font pas un manque.
        if (m.manque < 5) m.manque = 0;
        m.manque = Math.round(m.manque / 5) * 5;
        return m;
    }

    function bilan() {
        const mesures = actifs().map(mesurer);
        const grilles = {
            pro: masque(blocs.filter((b) => b.genre === 'pro').flatMap((b) => b.creneaux)),
            perso: masque(blocs.filter((b) => b.genre === 'perso').flatMap((b) => b.creneaux)),
        };
        const reserve = masque(actifs().flatMap((o) => o.creneaux));
        const temps = {};
        for (const g of ['pro', 'perso']) {
            // Une minute à la fois « travail » et « perso » est comptée au travail.
            const dedans = (i) => grilles[g][i] && (g === 'pro' || !grilles.pro[i]);
            const total = compter(dedans), pris = compter((i) => dedans(i) && reserve[i]);
            temps[g] = { total, pris, libre: total - pris };
        }
        for (const m of mesures) {
            const miens = masque(m.source.creneaux);
            const autre = m.genre && (m.genre === 'pro' ? 'perso' : 'pro');
            for (const b of blocs.filter((x) => x.genre === autre)) {
                const g = masque(b.creneaux);
                const conflit = compter((i) => miens[i] && g[i] && !grilles[m.genre][i]);
                if (conflit) { m.notes.push(`${duree(conflit)} sur « ${b.nom} »`); m.conflit = true; }
            }
            for (const a of actifs()) {
                if (a === m.source) continue;
                const g = masque(a.creneaux);
                if (compter((i) => miens[i] && g[i])) {
                    m.notes.push(`même heure que « ${a.nom} »`);
                    m.conflit = true;
                }
            }
        }
        return { mesures, temps };
    }

    function verdict({ mesures, temps }) {
        if (!mesures.length) return ['vide', 'Aucun objectif en cours : la semaine est à toi.'];
        const manque = { pro: 0, perso: 0, null: 0 };
        for (const m of mesures) manque[m.genre] += m.manque;
        const total = manque.pro + manque.perso + manque.null;
        const libre = temps.pro.libre + temps.perso.libre;
        if (total) {
            const debut = `Il manque ${duree(total)} par semaine à tes objectifs`;
            if (!temps.pro.total && !temps.perso.total) {
                return ['possible', `${debut}. Pose tes blocs de travail et de temps perso pour voir si ça rentre.`];
            }
            for (const g of ['pro', 'perso']) {
                if (manque[g] > temps[g].libre) {
                    const ou = g === 'pro' ? 'au travail' : 'en perso';
                    return ['impossible', `Ça ne rentre pas : il manque ${duree(manque[g])} par semaine `
                        + `${ou}, et il n'y reste que ${duree(temps[g].libre)} libres. `
                        + 'Réduis une cible, repousse une date ou agrandis un bloc.'];
                }
            }
            if (total > libre) {
                return ['impossible', `Ça ne rentre pas : ${debut.toLowerCase()}, et il ne reste que ${duree(libre)} libres.`];
            }
            const reste = manque.null || (manque.pro && manque.perso) ? `${duree(libre)} libres`
                : manque.pro ? `${duree(temps.pro.libre)} de travail libres`
                    : `${duree(temps.perso.libre)} de temps perso libres`;
            return ['possible', `${debut}. Il te reste ${reste} : ça peut rentrer, à toi de poser les créneaux.`];
        }
        const conflits = mesures.filter((m) => m.conflit).length;
        if (conflits) {
            return ['possible', `Le compte d'heures y est, mais ${conflits > 1 ? conflits + ' objectifs sont mal placés' : 'un objectif est mal placé'} (en orange).`];
        }
        const flous = mesures.filter((m) => m.incertain || m.besoin == null).length;
        if (flous) {
            return ['possible', `Ça tient, sous réserve : ${flous} objectif${flous > 1 ? 's sont mal chiffrés' : ' est mal chiffré'}.`];
        }
        return ['tient', 'Ta semaine tient : chaque objectif a la place qu\'il lui faut.'];
    }

    // ── Dessin ───────────────────────────────────────────────────────────────
    const y = (min) => (min - debutGrille) / 60 * PX_HEURE;

    function dessinerTout() {
        const b = bilan(), table = couleurs(blocs, objectifs);
        dessinerPanneau(b, table);
        dessinerBilan(b);
        if (!geste) dessinerGrille(table);
        const vide = blocsCharges && !blocs.length && modele.length > 0;
        $('semaine-vide').hidden = !vide;
        majAide();
    }

    function ligneSource(s, table, details) {
        const { fond, trait } = table.get(s);
        const li = creer('li', { className: 'semaine-source', data: { uuid: s.uuid || '' } });
        const puce = creer('span', { className: 'semaine-puce' });
        puce.style.cssText = `background:${fond};border-color:${trait}`;
        const bouton = creer('button', { className: 'semaine-choisir', title: 'Cliquer pour dessiner ses créneaux, ou glisser sur la grille' },
            puce, creer('span', { className: 'semaine-nom', textContent: s.nom }), details);
        bouton.setAttribute('aria-pressed', String(armee === s));
        bouton.addEventListener('pointerdown', (e) => saisirSource(e, s, trait));
        // detail === 0 : clavier. À la souris et au doigt, c'est relacher() qui arme.
        bouton.addEventListener('click', (e) => { if (e.detail === 0) armer(armee === s ? null : s); });
        li.append(bouton);
        return li;
    }

    function dessinerPanneau({ mesures }, table) {
        const foyer = document.activeElement && document.activeElement.closest('.semaine-source');
        const uuidFoyer = foyer && foyer.dataset.uuid;
        $('semaine-blocs').replaceChildren(...blocs.map((s) => {
            const li = ligneSource(s, table,
                creer('span', { className: 'semaine-detail', textContent: duree(somme(s.creneaux)) }));
            li.append(creer('button', {
                className: 'semaine-reglages', textContent: '✎', title: 'Renommer ou supprimer',
                ariaLabel: `Régler « ${s.nom} »`, onclick: (e) => bulleBloc(s, e.currentTarget),
            }));
            return li;
        }));
        $('semaine-objectifs').replaceChildren(...mesures.map((m) => {
            const texte = creer('span', { className: 'semaine-besoin' }, m.texte);
            for (const n of m.notes) texte.append(creer('span', { className: 'semaine-note', textContent: n }));
            const jauge = creer('span', { className: 'semaine-jauge' }, creer('span'));
            const part = m.besoin ? 1 - m.manque / m.besoin : 1;
            jauge.firstChild.style.width = `${m.besoin == null ? 0 : Math.round(100 * part)}%`;
            const li = ligneSource(m.source, table, texte);
            li.dataset.etat = m.besoin == null ? 'inconnu' : m.manque ? 'manque' : m.conflit ? 'conflit' : 'tient';
            li.querySelector('.semaine-choisir').append(jauge);
            return li;
        }));
        $('semaine-sans-objectif').hidden = !objectifsCharges || mesures.length > 0;
        if (uuidFoyer) {
            const b = document.querySelector(`.semaine-source[data-uuid="${uuidFoyer}"] .semaine-choisir`);
            if (b) b.focus({ preventScroll: true });
        }
    }

    function dessinerBilan(b) {
        const pret = blocsCharges && objectifsCharges;
        $('semaine-bilan').hidden = !pret;
        if (!pret) return;
        const [etatVerdict, phrase] = verdict(b);
        $('semaine-verdict').dataset.etat = etatVerdict;
        $('semaine-verdict').textContent = phrase;
        $('semaine-temps').replaceChildren(...['pro', 'perso'].map((g) => {
            const t = b.temps[g];
            const barre = creer('span', { className: 'semaine-barre' }, creer('span'));
            barre.firstChild.style.width = `${t.total ? 100 * t.pris / t.total : 0}%`;
            return creer('div', { data: { genre: g } },
                creer('strong', { textContent: `${GENRES[g]} ${duree(t.total)}` }), barre,
                creer('span', { textContent: `${duree(t.pris)} aux objectifs, ${duree(t.libre)} libres` }));
        }));
    }

    function dessinerGrille(table) {
        const tous = [...blocs, ...actifs()];
        const plusTot = Math.min(6 * 60, ...tous.flatMap((s) => s.creneaux.map((c) => c.debut)));
        debutGrille = Math.floor(plusTot / 60) * 60;
        const hauteur = y(1440);
        $('semaine-grille').style.setProperty('--heure', PX_HEURE + 'px');

        const heures = $('semaine-heures');
        heures.style.height = hauteur + 'px';
        heures.replaceChildren();
        for (let h = debutGrille / 60; h < 24; h++) {
            const rep = creer('span', { textContent: `${h} h` });
            rep.style.top = y(h * 60) + 'px';
            heures.append(rep);
        }
        for (const colonne of document.querySelectorAll('.semaine-colonne')) {
            colonne.style.height = hauteur + 'px';
            const morceaux = (sources) => ranger(sources.flatMap((s) => s.creneaux
                .filter((c) => c.jour === colonne.dataset.jour).map((c) => ({ s, c, debut: c.debut, fin: c.fin }))));
            colonne.replaceChildren(...morceaux(blocs).map((z) => creneauEl(z, table)),
                ...morceaux(actifs()).map((z) => creneauEl(z, table)));
        }
    }

    function creneauEl({ s, c, voie, voies }, table) {
        const { fond, trait } = table.get(s);
        const horaire = `${lisible(c.debut)} – ${lisible(c.fin)}`;
        const el = creer('div', {
            className: `semaine-creneau ${s.type}${c.fin - c.debut <= 60 ? ' court' : ''}`, tabIndex: 0, title: `${s.nom}, ${horaire}`,
            data: { source: s.uuid || '', jour: c.jour, debut: heure(c.debut), fin: heure(c.fin) },
        }, creer('span', { className: 'semaine-creneau-nom', textContent: s.nom }));
        el.setAttribute('role', 'button');
        if (c.fin - c.debut >= 60) el.append(creer('span', { className: 'semaine-creneau-heures', textContent: horaire }));
        el.append(creer('span', { className: 'semaine-poignee' }));
        // Un objectif laisse voir à gauche le bloc sur lequel il est posé.
        const marge = s.type === 'objectif' ? 14 : 0, large = (100 - marge) / voies;
        el.style.cssText = `top:${y(c.debut)}px;height:${y(c.fin) - y(c.debut)}px;`
            + `left:${marge + voie * large}%;width:${large}%;`
            + `background:${fond};border-color:${trait};color:${s.type === 'objectif' ? '#fff' : trait}`;
        el.addEventListener('pointerdown', (e) => saisirCreneau(e, s, c, el));
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); bulleCreneau(s, c, el); }
            if (e.key === 'Delete') supprimerCreneau(s, c);
        });
        return el;
    }

    // ── Gestes ───────────────────────────────────────────────────────────────
    function armer(s) {
        armee = s;
        $('semaine').classList.toggle('semaine-armee', !!s);
        fermerBulle();
        dessinerTout();
        // Petit écran : la grille est sous la liste, il faut l'amener pour dessiner.
        if (s && window.matchMedia('(max-width: 860px)').matches) {
            $('semaine-grille').style.scrollMarginTop = `${hauteurNav() + 28}px`;
            $('semaine-grille').scrollIntoView({ block: 'start' });
        }
    }

    function majAide() {
        $('semaine-fin').hidden = !armee;
        if (armee) $('semaine-fin').textContent = `Terminé avec « ${armee.nom} »`;
        $('semaine-aide').textContent = armee
            ? `Dessine les créneaux de « ${armee.nom} » sur la grille, puis « Terminé » (ou Échap).`
            : 'Tire sur la grille pour poser un créneau. Clique un bloc ou un objectif pour en dessiner plusieurs.';
    }

    const aimanter = (min) => Math.round(min / PAS) * PAS;
    const borner = (v, a, b) => Math.min(b, Math.max(a, v));

    function viser(e) {
        const colonnes = [...document.querySelectorAll('.semaine-colonne')];
        const boites = colonnes.map((c) => c.getBoundingClientRect());
        let i = boites.findIndex((b) => e.clientX >= b.left && e.clientX < b.right);
        const dedans = i >= 0 && e.clientY >= boites[0].top && e.clientY <= boites[0].bottom;
        if (i < 0) i = e.clientX < boites[0].left ? 0 : 6;
        return { dedans, colonne: colonnes[i], jour: JOURS[i],
                 min: borner(debutGrille + (e.clientY - boites[i].top) / PX_HEURE * 60, debutGrille, 1440) };
    }

    // Le fantôme montre où le créneau tombera, avec ses horaires.
    function fantome(jour, debut, fin, couleur) {
        let f = $('semaine-fantome');
        if (!jour) { if (f) f.remove(); return; }
        if (!f) f = creer('div', { id: 'semaine-fantome' });
        f.style.cssText = `top:${y(debut)}px;height:${y(fin) - y(debut)}px;border-color:${couleur || '#555'}`;
        f.textContent = `${lisible(debut)} – ${lisible(fin)}`;
        const colonne = document.querySelector(`.semaine-colonne[data-jour="${jour}"]`);
        if (f.parentElement !== colonne) colonne.append(f);
    }

    function commencer(e, g) {
        if (e.button || geste) return;
        geste = { ...g, x: e.clientX, y: e.clientY, bouge: false, pointeur: e.pointerId };
        document.addEventListener('pointermove', bouger);
        document.addEventListener('pointerup', relacher);
        document.addEventListener('pointercancel', abandonner);
    }

    function saisirSource(e, s, couleur) {
        // Au doigt, glisser doit continuer de faire défiler la page : toucher arme.
        commencer(e, { mode: 'source', s, couleur, fige: e.pointerType !== 'mouse' });
    }

    function saisirCreneau(e, s, c, el) {
        if (armee) return;        // laisser la colonne dessiner par-dessus
        e.stopPropagation();
        const poignee = e.target.classList.contains('semaine-poignee');
        commencer(e, { mode: poignee ? 'etirer' : 'deplacer', s, c, el, couleur: el.style.borderColor,
                       prise: viser(e).min - c.debut, fige: e.pointerType !== 'mouse' });
    }

    function saisirColonne(e) {
        const v = viser(e);
        commencer(e, { mode: 'dessiner', jour: v.jour, ancre: v.min,
                       fige: e.pointerType !== 'mouse' && !armee });
    }

    function bouger(e) {
        const g = geste;
        if (!g || e.pointerId !== g.pointeur || g.fige) return;
        if (!g.bouge) {
            if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 5) return;
            g.bouge = true;
            fermerBulle();
            $('semaine').classList.add('semaine-geste');
            if (g.el) g.el.classList.add('semaine-saisi');
        }
        const v = viser(e);
        if (g.mode === 'dessiner') {
            const debut = aimanter(Math.min(g.ancre, v.min)), fin = aimanter(Math.max(g.ancre, v.min));
            g.cible = { jour: g.jour, debut: Math.min(debut, 1440 - PAS), fin: Math.max(fin, debut + PAS) };
        } else if (g.mode === 'etirer') {
            g.cible = { ...g.c, fin: Math.max(aimanter(v.min), g.c.debut + PAS) };
        } else if (g.mode === 'deplacer') {
            const longueur = g.c.fin - g.c.debut;
            const debut = borner(aimanter(v.min - g.prise), debutGrille, 1440 - longueur);
            g.cible = { jour: v.jour, debut, fin: debut + longueur };
        } else {
            const debut = Math.min(aimanter(v.min), 1440 - 60);
            g.cible = v.dedans ? { jour: v.jour, debut, fin: debut + 60 } : null;
        }
        if (g.cible) fantome(g.cible.jour, g.cible.debut, g.cible.fin, armee ? couleurs(blocs, objectifs).get(armee).trait : g.couleur);
        else fantome(null);
    }

    function finGeste() {
        document.removeEventListener('pointermove', bouger);
        document.removeEventListener('pointerup', relacher);
        document.removeEventListener('pointercancel', abandonner);
        $('semaine').classList.remove('semaine-geste');
        if (geste && geste.el) geste.el.classList.remove('semaine-saisi');
        geste = null;
        fantome(null);
    }
    function abandonner() { finGeste(); dessinerTout(); }

    function relacher(e) {
        const g = geste;
        if (!g || e.pointerId !== g.pointeur) return;
        finGeste();
        if (g.mode === 'source') {
            if (!g.bouge) armer(armee === g.s ? null : g.s);
            else if (g.cible) ajouter(g.s, g.cible);
            else dessinerTout();
            return;
        }
        if (g.mode === 'dessiner') {
            let cible = g.cible;
            if (!g.bouge) {
                // Un clic dehors ferme la bulle ouverte, sans en ouvrir une autre.
                if (g.bulleOuverte) return;
                const debut = Math.min(Math.floor(g.ancre / 30) * 30, 1440 - 60);
                cible = { jour: g.jour, debut, fin: debut + 60 };
            }
            if (armee) ajouter(armee, cible);
            else bullePourQuoi(cible);
            return;
        }
        if (!g.bouge) { bulleCreneau(g.s, g.c, g.el); return; }
        modifier(g.s, { creneaux: g.s.creneaux.map((c) => (c === g.c ? g.cible : c)) },
            `« ${g.s.nom} » : ${NOMS_JOURS[JOURS.indexOf(g.cible.jour)].toLowerCase()} `
            + `${lisible(g.cible.debut)} – ${lisible(g.cible.fin)}.`);
    }

    // ── Bulles ───────────────────────────────────────────────────────────────
    let retourFoyer = null;

    function ouvrirBulle(ancre, ...contenu) {
        const bulle = $('semaine-bulle'), zone = $('semaine').getBoundingClientRect();
        const a = ancre.getBoundingClientRect();
        retourFoyer = ancre;
        bulle.replaceChildren(...contenu);
        bulle.hidden = false;
        const large = bulle.offsetWidth, haut = bulle.offsetHeight;
        // À droite de l'ancre si elle y tient, sinon à gauche ; toujours dans la section.
        let gauche = a.right - zone.left + 8;
        if (gauche + large > zone.width) gauche = a.left - zone.left - large - 8;
        bulle.style.left = borner(gauche, 0, Math.max(0, zone.width - large)) + 'px';
        const haute = 8 + hauteurNav();
        const dansEcran = borner(a.top, haute, Math.max(haute, window.innerHeight - haut - 8));
        bulle.style.top = Math.max(0, dansEcran - zone.top) + 'px';
    }

    function fermerBulle() {
        const bulle = $('semaine-bulle');
        if (bulle.hidden) return;
        const dedans = bulle.contains(document.activeElement);
        bulle.hidden = true;
        bulle.replaceChildren();
        if (!geste) fantome(null);
        if (dedans && retourFoyer && retourFoyer.isConnected) retourFoyer.focus({ preventScroll: true });
    }

    const boutonsGenre = (choisir, courant) => creer('div', { className: 'semaine-genres' },
        ...Object.keys(GENRES).map((g) => {
            const b = creer('button', { textContent: GENRES[g], className: `genre-${g}`, onclick: () => choisir(g) });
            if (courant) b.setAttribute('aria-pressed', String(g === courant));
            return b;
        }));

    function champNom(id, valeur) {
        return creer('input', { type: 'text', id, value: valeur, maxLength: 60, autocomplete: 'off',
                                placeholder: 'Famille, sport, cours…', ariaLabel: 'Nom du bloc' });
    }

    function bullePourQuoi(cible) {
        fantome(cible.jour, cible.debut, cible.fin);
        const table = couleurs(blocs, objectifs);
        const choix = (sources) => sources.map((s) => {
            const puce = creer('span', { className: 'semaine-puce' });
            puce.style.cssText = `background:${table.get(s).fond};border-color:${table.get(s).trait}`;
            return creer('button', { className: 'semaine-choix',
                onclick: () => { fermerBulle(); ajouter(s, cible); } }, puce, s.nom);
        });
        const nom = champNom('nouveau-bloc-nom', '');
        const contenu = [creer('strong', { textContent: 'C\'est pour quoi ?' })];
        if (blocs.length) contenu.push(creer('div', { className: 'semaine-liste-choix' }, ...choix(blocs)));
        if (actifs().length) {
            contenu.push(creer('span', { className: 'semaine-intertitre', textContent: 'Un objectif' }),
                creer('div', { className: 'semaine-liste-choix' }, ...choix(actifs())));
        }
        contenu.push(creer('span', { className: 'semaine-intertitre', textContent: 'Un nouveau bloc' }), nom,
            boutonsGenre((genre) => {
                const texte = nom.value.trim() || (genre === 'pro' ? 'Travail' : 'Temps perso');
                fermerBulle();
                // Sans nom, « Perso » veut dire le bloc perso s'il existe déjà.
                ajouter(blocs.find((b) => b.nom === texte && b.genre === genre) || nouveauBloc(texte, genre), cible);
            }));
        ouvrirBulle($('semaine-fantome'), ...contenu);
        $('semaine-bulle').querySelector('button, input').focus({ preventScroll: true });
    }

    function supprimerCreneau(s, c) {
        fermerBulle();
        modifier(s, { creneaux: s.creneaux.filter((x) => x !== c) }, `Créneau de « ${s.nom} » supprimé.`);
    }

    // La bulle règle ensemble les jours qui ont ces mêmes horaires : ce sont les jours allumés.
    function bulleCreneau(s, c, ancre) {
        let { debut, fin } = c;
        const memes = (x) => x.debut === debut && x.fin === fin;
        const champ = (id, min, nom) => creer('input', { type: 'time', id, step: 900, value: heure(min), ariaLabel: nom });
        const de = champ('creneau-debut', debut, 'Début'), a = champ('creneau-fin', fin, 'Fin');
        const erreur = creer('span', { className: 'semaine-bulle-erreur' });
        const jours = creer('div', { className: 'semaine-jours' });
        const majJours = () => jours.replaceChildren(...JOURS.map((j, i) => {
            const mis = s.creneaux.some((x) => x.jour === j && memes(x));
            const b = creer('button', { className: 'semaine-jour', textContent: NOMS_JOURS[i][0],
                title: NOMS_JOURS[i], ariaLabel: NOMS_JOURS[i], data: { jour: j },
                onclick: () => {
                    const reste = s.creneaux.filter((x) => !(x.jour === j && memes(x)));
                    modifier(s, { creneaux: mis ? reste : [...reste, { jour: j, debut, fin }] },
                        `« ${s.nom} » : ${NOMS_JOURS[i].toLowerCase()} ${mis ? 'retiré' : 'ajouté'}.`);
                    if (!s.creneaux.some(memes)) fermerBulle();
                    else { majJours(); majSupprimer(); jours.children[i].focus(); }
                } });
            b.setAttribute('aria-pressed', String(mis));
            return b;
        }));
        const supprimer = creer('button', { className: 'semaine-supprimer', onclick: () => {
            fermerBulle();
            modifier(s, { creneaux: s.creneaux.filter((x) => !memes(x)) }, `Créneau de « ${s.nom} » supprimé.`);
        } });
        const majSupprimer = () => {
            const n = s.creneaux.filter(memes).length;
            supprimer.textContent = n > 1 ? `Supprimer ces ${n} créneaux` : 'Supprimer ce créneau';
        };
        const changer = () => {
            if (!de.value || !a.value) return;
            const nouveau = { debut: minutes(de.value), fin: a.value === '00:00' ? 1440 : minutes(a.value) };
            if (nouveau.fin <= nouveau.debut) { erreur.textContent = 'La fin doit suivre le début.'; return; }
            erreur.textContent = '';
            const creneaux = s.creneaux.map((x) => (memes(x) ? { ...x, ...nouveau } : x));
            ({ debut, fin } = nouveau);
            modifier(s, { creneaux }, `« ${s.nom} » : ${lisible(debut)} – ${lisible(fin)}.`);
            majJours();
            majSupprimer();
        };
        de.addEventListener('change', changer);
        a.addEventListener('change', changer);
        majJours();
        majSupprimer();
        ouvrirBulle(ancre,
            creer('strong', { textContent: s.nom }),
            creer('div', { className: 'semaine-horaires' }, de, ' à ', a), erreur,
            creer('span', { className: 'semaine-intertitre', textContent: 'Mêmes horaires ces jours-là' }), jours, supprimer);
        de.focus({ preventScroll: true });
    }

    function bulleBloc(s, ancre) {
        const nom = champNom('bloc-nom', s.nom);
        const renommer = () => {
            const texte = nom.value.trim();
            if (texte && texte !== s.nom) modifier(s, { nom: texte }, `Bloc renommé « ${texte} ».`);
        };
        nom.addEventListener('change', renommer);
        nom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { renommer(); fermerBulle(); } });
        ouvrirBulle(ancre, nom,
            boutonsGenre((genre) => {
                fermerBulle();
                if (genre !== s.genre) modifier(s, { genre }, `« ${s.nom} » compte maintenant en ${GENRES[genre].toLowerCase()}.`);
            }, s.genre),
            creer('button', { className: 'semaine-supprimer', textContent: 'Supprimer ce bloc',
                onclick: () => { fermerBulle(); modifier(s, { retiree: true }, `Bloc « ${s.nom} » supprimé.`); } }));
        nom.focus({ preventScroll: true });
        nom.select();
    }

    function bulleNouveauBloc(e) {
        const ancre = e.currentTarget, nom = champNom('nouveau-bloc-nom', '');
        ouvrirBulle(ancre, creer('strong', { textContent: 'Nouveau bloc' }), nom,
            boutonsGenre((genre) => {
                const s = nouveauBloc(nom.value.trim() || (genre === 'pro' ? 'Travail' : 'Temps perso'), genre);
                fermerBulle();
                modifier(s, {}, `Bloc « ${s.nom} » créé.`);
                armer(s);         // la suite naturelle : le dessiner
            }));
        nom.focus({ preventScroll: true });
    }

    // ── Chargement ───────────────────────────────────────────────────────────
    function recevoirObjectifs(goals) {
        const connus = new Map(objectifs.map((o) => [o.uuid, o]));
        objectifs = goals.map((g) => {
            const s = connus.get(g.uuid) || { type: 'objectif', uuid: g.uuid };
            // Une écriture encore en route : la fiche relue est en retard sur la grille.
            if (occupee(s)) g.creneaux = versApi(s.creneaux);
            Object.assign(s, { fiche: g, nom: g.phrase, genre: genreObjectif(g), creneaux: depuisApi(g.creneaux) });
            if (!occupee(s)) s.enregistre = etat(s);
            return s;
        });
        if (armee && armee.type === 'objectif' && !objectifs.includes(armee)) armer(null);
        objectifsCharges = true;
        fermerBulle();
        dessinerTout();
        if (canal) canal.postMessage('modifiee');
    }

    async function chargerBlocs() {
        try {
            const d = await appeler('/api/semaine', 'GET');
            blocs = d.blocs.map((b) => {
                const s = { type: 'bloc', uuid: b.uuid, nom: b.nom, genre: b.genre, creneaux: depuisApi(b.creneaux) };
                s.enregistre = etat(s);
                return s;
            });
            modele = d.modele || [];
            const casses = (d.illisibles || []).filter((i) => !objectifs.some((o) => o.uuid === i.uuid));
            blocsCharges = true;
            if (modele.length) proposerModele();
            if (casses.length) {
                $('semaine-erreur').textContent = 'Illisible, donc absent de la semaine : '
                    + casses.map((i) => `« ${i.nom} »`).join(', ') + '.';
            }
        } catch (e) {
            $('semaine-erreur').textContent = 'Chargement de la semaine impossible : ' + e.message;
        }
        dessinerTout();
    }

    function proposerModele() {
        $('semaine-vide').replaceChildren(
            creer('strong', { textContent: 'Ta semaine est vide.' }),
            creer('span', { textContent: 'Tes horaires habituels : '
                + modele.map((b) => `${b.nom} ${duree(somme(depuisApi(b.creneaux)))}`).join(', ') + '.' }),
            creer('button', { className: 'semaine-principal', textContent: 'Partir de ces horaires', onclick: () => {
                const poses = modele.map((b) => ({ ...nouveauBloc(b.nom, b.genre), creneaux: depuisApi(b.creneaux) }));
                modele = [];
                for (const s of poses) { delete s.neuve; blocs.push(s); enAttente.add(s); }
                dessinerTout();
                vider();
            } }),
            creer('span', { textContent: 'ou tire directement sur la grille.' }));
    }

    // Squelette : posé une fois, pour que la grille soit visible avant les données.
    $('semaine-jours-entete').replaceChildren(creer('span'), ...NOMS_JOURS.map((n) => (
        creer('span', { title: n }, creer('span', { className: 'long', textContent: n }),
            creer('span', { className: 'court', textContent: n[0] })))));
    $('semaine-grille').append(creer('div', { id: 'semaine-heures' }), ...JOURS.map((j) => {
        const colonne = creer('div', { className: 'semaine-colonne', data: { jour: j } });
        colonne.addEventListener('pointerdown', (e) => {
            const bulleOuverte = !$('semaine-bulle').hidden;
            saisirColonne(e);
            if (geste) geste.bulleOuverte = bulleOuverte;
        });
        return colonne;
    }));
    $('semaine-nouveau-bloc').addEventListener('click', bulleNouveauBloc);
    $('semaine-fin').addEventListener('click', () => armer(null));
    $('semaine-erreur').addEventListener('click', () => { $('semaine-erreur').textContent = ''; });

    document.addEventListener('pointerdown', (e) => {
        if (!$('semaine-bulle').contains(e.target)) fermerBulle();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (geste) abandonner();
        else if (!$('semaine-bulle').hidden) fermerBulle();
        else if (armee) armer(null);
    });
    window.addEventListener('beforeunload', (e) => { if (enCours || enAttente.size) e.preventDefault(); });
    document.addEventListener('objectifs:charges', (e) => recevoirObjectifs(e.detail));

    dessinerTout();
    chargerBlocs();
}());
