// @ts-check
/**
 * Lot 4 des agendas : les reunions Outlook a l'ecran (maquette validee le 28/12/2026).
 *
 * Une reunion est une tache qui porte `agendaId`. Outlook possede sa date, sa duree,
 * son titre et son existence ; l'interface ne doit rien proposer qui les change.
 *
 * - Calendrier : « Relire Outlook » et l'etat de la derniere lecture ; bandeau des
 *   changements ; reunions grises, verrouillees, en pointilles si provisoires. Le bloc
 *   de plan d'une reunion n'est pas affiche : la tache fait foi, le plan peut dater.
 * - Listes, kanban, graphe : reunions masquees par defaut, bouton partage par les pages.
 * - Le plan n'est jamais recalcule tout seul.
 *
 * Toute l'API est stubbee.
 */
const { test, expect } = require('@playwright/test');

const U_R = 'a9a9a9a9-0000-4000-8000-000000000001';
const U_T = 'a9a9a9a9-0000-4000-8000-000000000002';
const U_X = 'a9a9a9a9-0000-4000-8000-000000000003';

const p2 = n => String(n).padStart(2, '0');
function local(jours, heure, minute = 0) {
  const d = new Date();
  d.setDate(d.getDate() + jours);
  d.setHours(heure, minute, 0, 0);
  return d;
}
const tw = d => d.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
const isoLocal = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
  + `T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
const ilYA = minutes => isoLocal(new Date(Date.now() - minutes * 60000));

const REUNION = { id: 4, uuid: U_R, status: 'pending', description: 'Revue de projet',
  scheduled: tw(local(0, 10)), estTime: 'PT1H', project: 'NPD.Orion',
  tags: ['fixed', 'meeting', 'pro'], agendaId: 'outlook:AB', urgency: 5 };
const TACHE = { id: 5, uuid: U_T, status: 'pending', description: 'Tracer le carter',
  scheduled: tw(local(0, 14)), estTime: 'PT1H', project: 'NPD.Orion', tags: ['pro'], urgency: 4 };

function etatAgenda(champs = {}) {
  return { derniere: { quand: ilYA(4), succes: true, message: '', outlook_ferme: false },
    derniere_reussie: ilYA(4), changements: [], signalements: [], provisoires: [],
    recalculer: false, automatique: true, ...champs };
}

const CHANGEMENTS = [
  { genre: 'deplacee', uuid: U_R, titre: 'Revue de projet', debut: '20270105T130000Z',
    avant: '20270105T090000Z', apres: '20270105T130000Z' },
  { genre: 'deplacee', uuid: U_X, titre: 'Point achats', debut: '20270106T130000Z',
    avant: '20270106T090000Z', apres: '20270106T130000Z' },
  { genre: 'annulee', uuid: U_T, titre: 'Comité <b>technique</b>', debut: '20270107T140000Z',
    dependants: ['Préparer les plans'] },
];

/** Stubbe l'API. `monde` est relu a chaque requete : le test peut le changer. */
async function preparer(page, monde) {
  const vus = { vu: 0, relire: 0, calculer: 0, modify: [], etat: 0 };
  const json = corps => ({ status: 200, contentType: 'application/json',
    body: JSON.stringify(corps) });
  const taches = () => monde.taches || [REUNION, TACHE];
  await page.route('**/plan.json', r => monde.plan
    ? r.fulfill(json(monde.plan)) : r.fulfill({ status: 404, body: '' }));
  await page.route('**/api/tasks**', r => r.fulfill(json({ success: true,
    tasks: taches().filter(t => t.status === 'pending') })));
  await page.route('**/api/tasks/planned', r => r.fulfill(json({ success: true,
    data: taches().filter(t => t.scheduled) })));
  for (const [route, corps] of [['contexts', { success: true, data: [] }],
    ['projects', { success: true, projects: ['NPD.Orion'] }], ['tags', { success: true, tags: [] }],
    ['kanban/columns', { columns: ['Doing'] }]]) {
    await page.route('**/api/' + route, r => r.fulfill(json(corps)));
  }
  await page.route('**/api/agendas', r => {
    vus.relire++;
    if (monde.apresRelire) monde.agenda = monde.apresRelire;
    return r.fulfill(monde.reponseRelire
      || json({ success: true, data: { changements: [], signalements: [] } }));
  });
  await page.route('**/api/agendas/etat', r => {
    vus.etat++;
    return r.fulfill(json({ success: true, data: monde.agenda }));
  });
  await page.route('**/api/agendas/vu', r => {
    vus.vu++;
    monde.agenda = { ...monde.agenda, changements: [], recalculer: false };
    return r.fulfill(json({ success: true }));
  });
  await page.route('**/api/plan/calculer', r => {
    vus.calculer++;
    if (monde.pendantCalcul) monde.agenda = monde.pendantCalcul;
    return r.fulfill(json({ success: true, data: { statut: 'en_cours' } }));
  });
  await page.route('**/api/plan/etat', r => r.fulfill(json({ success: true,
    data: { statut: 'termine', duree_s: 1 } })));
  await page.route('**/api/task/*/modify', r => {
    vus.modify.push(r.request().postDataJSON());
    return r.fulfill(json({ success: true, task: taches()[0] }));
  });
  await page.route('**/api/graphe**', r => r.fulfill(json({ projet: 'NPD.Orion',
    noeuds: [REUNION, TACHE].map(t => ({ uuid: t.uuid, description: t.description,
      project: t.project, estTime: t.estTime, due: null, externe: false,
      fige: !!t.agendaId, dans_projet: true, reunion: !!t.agendaId })),
    aretes: [{ de: U_R, vers: U_T }] })));
  return vus;
}

async function ouvrirCalendrier(page, monde = {}) {
  monde.agenda = monde.agenda || etatAgenda();
  const vus = await preparer(page, monde);
  await page.goto('/calendar-planner.html');
  await expect.poll(() => page.evaluate(() => allTasks.length)).toBeGreaterThan(0);
  await expect.poll(() => vus.etat).toBeGreaterThan(0);
  return vus;
}

const etat = page => page.locator('#agenda-etat');
const bandeau = page => page.locator('#agenda-bandeau');
const blocReunion = page => page.locator('.bloc-reunion');

test.describe('calendrier : etat de la lecture', () => {
  const hier = local(-1, 17, 42);
  const cas = [
    ['reussie', {}, 'ok', 'Agenda lu il y a 4 min'],
    ['Outlook ferme', { derniere: { quand: ilYA(1), succes: false, message: 'Outlook est fermé.',
      outlook_ferme: true }, derniere_reussie: isoLocal(hier) },
    'ferme', 'Outlook fermé · dernière lecture hier 17:42'],
    ['echec', { derniere: { quand: ilYA(1), succes: false, message: 'Dossier illisible',
      outlook_ferme: false }, derniere_reussie: isoLocal(new Date(Date.now() - 3 * 864e5)) },
    'echec', /^Lecture en échec · dernière lecture \S+ \d\d\/\d\d \d\d:\d\d$/],
    ['jamais', { derniere: null, derniere_reussie: null }, 'jamais', 'Agenda pas encore lu'],
    ['incomplete', { signalements: [{ genre: 'lecture_douteuse', erreurs: 2 }] },
      'ferme', 'Lecture incomplète · dernière lecture il y a 4 min'],
  ];
  for (const [nom, champs, niveau, texte] of cas) {
    test(nom, async ({ page }) => {
      await ouvrirCalendrier(page, { agenda: etatAgenda(champs) });
      await expect(etat(page)).toHaveText(texte);
      await expect(etat(page)).toHaveAttribute('data-niveau', niveau);
      await expect(bandeau(page)).toBeHidden();
    });
  }

  test('un echec dit pourquoi et laisse les reunions en place', async ({ page }) => {
    await ouvrirCalendrier(page, { agenda: etatAgenda({ derniere: { quand: ilYA(1),
      succes: false, message: 'Dossier illisible', outlook_ferme: false } }) });
    await expect(etat(page)).toHaveAttribute('title', /Dossier illisible/);
    await expect(blocReunion(page)).toHaveCount(1);
  });

  test('« Relire Outlook » relit, puis recharge les taches', async ({ page }) => {
    const monde = { taches: [TACHE], agenda: etatAgenda({ derniere: null, derniere_reussie: null }) };
    const vus = await ouvrirCalendrier(page, monde);
    await expect(blocReunion(page)).toHaveCount(0);
    monde.taches = [REUNION, TACHE];
    monde.apresRelire = etatAgenda({ derniere_reussie: ilYA(0) });
    await page.locator('#relire-agenda-btn').click();
    await expect(etat(page)).toHaveText("Agenda lu à l'instant");
    await expect(blocReunion(page)).toHaveCount(1);
    await expect(page.locator('#relire-agenda-btn')).toBeEnabled();
    expect(vus.relire).toBe(1);
  });

  test('409 : le refus du serveur est affiche', async ({ page }) => {
    await ouvrirCalendrier(page, { agenda: etatAgenda(), reponseRelire: { status: 409,
      contentType: 'application/json', body: JSON.stringify({ detail: 'Un calcul est en cours.' }) } });
    await page.locator('#relire-agenda-btn').click();
    await expect(etat(page)).toHaveText('Un calcul est en cours.');
    await expect(page.locator('#relire-agenda-btn')).toBeEnabled();
  });
});

test.describe('calendrier : bandeau des changements', () => {
  const agenda = () => etatAgenda({ changements: CHANGEMENTS, recalculer: true });

  test('compte, detail, et rien de calcule tout seul', async ({ page }) => {
    const vus = await ouvrirCalendrier(page, { agenda: agenda() });
    await expect(bandeau(page)).toContainText(
      'Agenda modifié depuis le dernier plan : 2 réunions déplacées, 1 annulée.');
    const detail = page.locator('#agenda-detail');
    const bouton = page.locator('#agenda-detail-btn');
    await expect(detail).toBeHidden();
    await expect(bouton).toHaveAttribute('aria-expanded', 'false');
    await bouton.click();
    await expect(bouton).toHaveAttribute('aria-expanded', 'true');
    await expect(detail.locator('li')).toHaveCount(3);
    await expect(detail.locator('li').first())
      .toHaveText(/^Revue de projet : mar\. 05\/01 \d\d:00 → mar\. 05\/01 \d\d:00$/);
    // Le titre vient d'Outlook : jamais interprete comme du balisage.
    await expect(detail.locator('li').last()).toHaveText(
      /^Comité <b>technique<\/b> \(jeu\. 07\/01 \d\d:00\) : annulée\. 1 tâche en dépendait\.$/);
    expect(vus.calculer).toBe(0);
    expect(vus.vu).toBe(0);
  });

  test('« Ignorer » marque comme vu sans calculer', async ({ page }) => {
    const vus = await ouvrirCalendrier(page, { agenda: agenda() });
    await page.locator('#agenda-ignorer-btn').click();
    await expect(bandeau(page)).toBeHidden();
    expect([vus.vu, vus.calculer]).toEqual([1, 0]);
  });

  test('« Recalculer » lance le calcul ; le bandeau part quand il finit', async ({ page }) => {
    const vus = await ouvrirCalendrier(page, { agenda: agenda() });
    await page.locator('#agenda-recalculer-btn').click();
    await expect(bandeau(page)).toBeHidden({ timeout: 10000 });
    expect([vus.vu, vus.calculer]).toEqual([1, 1]);
  });

  test('au chargement : un calcul est deja parti depuis ces changements', async ({ page }) => {
    await ouvrirCalendrier(page, { agenda: { ...agenda(), recalculer: false } });
    await expect(bandeau(page)).toContainText('pris en compte dans ce plan');
    await expect(page.locator('#agenda-recalculer-btn')).toBeHidden();
  });

  test('un changement trouve par le calcul lui-meme reste a lire', async ({ page }) => {
    // Le serveur relit Outlook avant de calculer : l'annulation decouverte la est
    // dans le plan, mais l'utilisateur ne l'a jamais vue.
    const monde = { agenda: etatAgenda({ changements: CHANGEMENTS.slice(0, 1), recalculer: true }) };
    monde.pendantCalcul = agenda();
    const vus = await ouvrirCalendrier(page, monde);
    await page.locator('#agenda-recalculer-btn').click();
    await expect(bandeau(page)).toContainText('1 annulée', { timeout: 10000 });
    await expect(bandeau(page)).toContainText('pris en compte dans ce plan');
    await expect(page.locator('#agenda-recalculer-btn')).toBeHidden();
    expect(vus.vu).toBe(0);
  });
});

test.describe('calendrier : reunions verrouillees', () => {
  const evenement = page => page.evaluate(id => {
    const ev = calendar.getEvent(id, 'reunion');
    return ev && { isReadOnly: ev.isReadOnly };
  }, U_R);

  test('grise, cadenas, lecture seule ; une tache ordinaire ne change pas', async ({ page }) => {
    await ouvrirCalendrier(page);
    await expect(blocReunion(page)).toHaveText('🔒 Revue de projet');
    await expect(blocReunion(page)).not.toHaveClass(/provisoire/);
    expect(await evenement(page)).toEqual({ isReadOnly: true });
    expect(await page.evaluate(id => calendar.getEvent(id, 'scheduled').isReadOnly, U_T)).toBe(false);
  });

  test('provisoire', async ({ page }) => {
    await ouvrirCalendrier(page, { agenda: etatAgenda({ provisoires: [U_R] }) });
    await expect(blocReunion(page)).toHaveText('🔒 Revue de projet (provisoire)');
    await expect(blocReunion(page)).toHaveClass(/bloc-reunion--provisoire/);
  });

  test('deplacer ou retirer : refuse sans rien ecrire', async ({ page }) => {
    const vus = await ouvrirCalendrier(page);
    await expect(blocReunion(page)).toHaveCount(1);
    await page.evaluate(async id => {
      window.alert = () => {};
      const event = calendar.getEvent(id, 'reunion');
      await handleBeforeUpdateEvent({ event, changes: { start: new Date() } });
      await handleBeforeDeleteEvent(event);
    }, U_R);
    expect(vus.modify).toEqual([]);
    expect(await evenement(page)).toEqual({ isReadOnly: true });
  });

  test('le plan ne la montre pas une seconde fois, a son ancien horaire', async ({ page }) => {
    // Un plan entierement passe n'est pas affiche : sans heure figee, rouge apres 17 h.
    await page.clock.setFixedTime(local(0, 7));
    const bloc = (h) => ({ indice: 0, debut: isoLocal(local(0, h)), fin: isoLocal(local(0, h + 1)),
      externe: false, agrege: false, opportuniste: false, precision: 'heure' });
    const plan = { version: 1, statut: 'OPTIMAL', retard_total: 0, en_retard: [],
      t0: isoLocal(local(0, 0)), granularite_minutes: 30, taches: {
        [U_R]: { description: 'Revue de projet', projet: null, debut: bloc(8).debut,
          fin: bloc(8).fin, due: null, blocs: [bloc(8)] },
        [U_X]: { description: 'Annulée', projet: null, debut: bloc(12).debut,
          fin: bloc(12).fin, due: null, blocs: [bloc(12)] },
        [U_T]: { description: 'Tracer le carter', projet: null, debut: bloc(16).debut,
          fin: bloc(16).fin, due: null, blocs: [bloc(16)] } } };
    // `task scheduled.not: export` rend aussi les taches supprimees.
    const annulee = { ...REUNION, uuid: U_X, description: 'Annulée', status: 'deleted',
      agendaId: 'outlook:CD', scheduled: tw(local(0, 12)) };
    await ouvrirCalendrier(page, { plan, taches: [REUNION, TACHE, annulee] });
    await expect(page.locator('.bloc-plan')).toHaveCount(1);
    await expect(page.locator('.bloc-plan')).toContainText('Tracer le carter');
    await expect(blocReunion(page)).toHaveCount(1);
    await expect(page.locator('.calendar-event-hors-filtre')).toHaveCount(0);
  });

  test('la fiche dit ce qui se change ou, et ouvre l\'editeur', async ({ page }) => {
    await ouvrirCalendrier(page);
    await blocReunion(page).click({ delay: 100 }); // TOAST UI ignore un clic instantane
    const fiche = page.locator('.toastui-calendar-detail-container');
    await expect(fiche).toContainText('🔒 Revue de projet');
    await expect(fiche).toContainText(
      'Vient d\'Outlook. La date, la durée et le titre se changent dans Outlook.');
    await expect(fiche).toContainText('Modifiables ici : projet, tags, dépendances, notes.');
    await expect(fiche.locator('.toastui-calendar-edit-button, .toastui-calendar-delete-button'))
      .toHaveCount(0);
    await fiche.getByRole('button', { name: 'Modifier ces champs' }).click();
    await expect(page.locator('#task-editor-description')).toHaveValue('Revue de projet');
    await expect(fiche).toBeHidden();
  });

  test('une reunion passee n\'est pas « a replanifier »', async ({ page }) => {
    const hier = { scheduled: tw(local(-1, 9)) };
    await ouvrirCalendrier(page, { taches: [{ ...REUNION, ...hier }, { ...TACHE, ...hier }] });
    await expect(page.locator('#a-replanifier-titre')).toHaveText('À replanifier (1)');
  });
});

test.describe('listes : reunions masquees par defaut', () => {
  const bouton = page => page.locator('#reunions-btn');

  test('liste : bouton, carte grise, sans suppression ; choix retenu au kanban', async ({ page }) => {
    await preparer(page, {});
    await page.goto('/index.html');
    const cartes = page.locator('#tasks-container .task-card');
    await expect(cartes).toHaveCount(1);
    await expect(bouton(page)).toHaveText('Afficher les réunions (1)');
    await expect(bouton(page)).toHaveAttribute('aria-pressed', 'false');
    await bouton(page).click();
    await expect(cartes).toHaveCount(2);
    await expect(bouton(page)).toHaveText('Masquer les réunions (1)');
    await expect(bouton(page)).toHaveAttribute('aria-pressed', 'true');
    const carte = page.locator('.task-card--reunion');
    await expect(carte).toHaveCount(1);
    await expect(carte.locator('.task-description')).toHaveText('🔒 Revue de projet');
    await expect(carte.locator('.task-origine')).toHaveText('Outlook');
    await carte.locator('.dropdown-expand').click();
    await expect(carte.locator('.task-done')).toBeVisible();
    await expect(carte.locator('.task-delete')).toBeHidden();

    await page.goto('/kanban.html');
    await expect(bouton(page)).toHaveText('Masquer les réunions (1)');
    await expect(page.locator('.kanban-card')).toHaveCount(2);
    await expect(page.locator('.kanban-card--reunion')).toContainText('🔒 Revue de projet');
    await bouton(page).click();
    await expect(page.locator('.kanban-card')).toHaveCount(1);
  });

  test('pas de bouton sans reunion', async ({ page }) => {
    await preparer(page, { taches: [TACHE] });
    await page.goto('/index.html');
    await expect(page.locator('#tasks-container .task-card')).toHaveCount(1);
    await expect(bouton(page)).toBeHidden();
  });

  test('graphe : noeud masque puis verrouille', async ({ page }) => {
    await preparer(page, {});
    await page.addInitScript(() => localStorage.setItem('graphe-projets', '["NPD.Orion"]'));
    await page.goto('/graphe.html');
    const noeud = uuid => page.locator(`#graphe-svg [data-uuid="${uuid}"]`);
    await expect(noeud(U_T)).toBeVisible();
    await expect(noeud(U_R)).toHaveCount(0);
    await expect(bouton(page)).toHaveText('Afficher les réunions (1)');
    await bouton(page).click();
    await expect(noeud(U_R)).toHaveClass(/reunion/);
    await expect(noeud(U_R)).toContainText('🔒 Revue de projet');
    await noeud(U_R).click();
    await expect(page.locator('#graphe-modifier')).toBeVisible();
    await expect(page.locator('#graphe-supprimer')).toBeHidden();
    await expect(page.locator('#graphe-decouper')).toBeHidden();
  });

  test('accueil : du jour oui, a replanifier non', async ({ page }) => {
    await preparer(page, { taches: [REUNION, { ...REUNION, uuid: U_X, scheduled: tw(local(-1, 9)) }] });
    await page.goto('/accueil.html');
    await expect(page.locator('#accueil-aujourdhui-liste .task-card--reunion')).toHaveCount(1);
    await expect(page.locator('#accueil-a-replanifier')).toBeHidden();
  });
});

test.describe('editeur', () => {
  const ouvrirEditeur = (page, tache) => page.evaluate(t => taskEditor.showForTask(t), tache);
  const champ = (page, nom) => page.locator('#task-editor-' + nom);

  test('champs d\'Outlook verrouilles et jamais envoyes ; tags fixed et meeting tenus', async ({ page }) => {
    const vus = await preparer(page, {});
    await page.goto('/index.html');
    await expect(page.locator('#tasks-container .task-card')).toHaveCount(1);
    await ouvrirEditeur(page, REUNION);
    for (const nom of ['description', 'duration', 'scheduled']) {
      await expect(champ(page, nom)).toBeDisabled();
    }
    await expect(page.locator('.task-editor-agenda')).toContainText('se changent dans Outlook');
    await expect(page.locator('.tag-puce[data-tag="meeting"] .tag-puce-retirer')).toHaveCount(0);
    await expect(page.locator('.tag-puce[data-tag="fixed"] .tag-puce-retirer')).toHaveCount(0);
    await page.locator('.tag-puce[data-tag="pro"] .tag-puce-retirer').click();
    await champ(page, 'tags').press('Backspace');
    await champ(page, 'project').fill('NPD.Triton');
    await page.locator('#task-editor-form button[type="submit"]').click();
    await expect.poll(() => vus.modify.length).toBe(1);
    const corps = vus.modify[0];
    expect(corps.project).toBe('NPD.Triton');
    expect(corps.tags).toEqual(['fixed', 'meeting']);
    for (const cle of ['description', 'estTime', 'duration', 'scheduled']) {
      expect(corps).not.toHaveProperty(cle);
    }
  });

  test('une tache ordinaire ouverte ensuite est libre', async ({ page }) => {
    await preparer(page, {});
    await page.goto('/index.html');
    await expect(page.locator('#tasks-container .task-card')).toHaveCount(1);
    await ouvrirEditeur(page, REUNION);
    await expect(champ(page, 'description')).toBeDisabled();
    await ouvrirEditeur(page, { ...TACHE, tags: ['fixed'] });
    for (const nom of ['description', 'duration', 'scheduled']) {
      await expect(champ(page, nom)).toBeEnabled();
    }
    await expect(page.locator('.task-editor-agenda')).toBeHidden();
    await expect(page.locator('.tag-puce[data-tag="fixed"] .tag-puce-retirer')).toHaveCount(1);
  });
});
