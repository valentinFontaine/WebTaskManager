#!/usr/bin/env python3
"""
Contrat de la vue d'ensemble (vue_ensemble.py, GET /api/vue-ensemble).

    construire_vue(taches, terminees, maintenant, projets=(), cible=None,
                   essai=None, visibles=None, tags_qui=()) -> dict

Fonction pure. `taches` : export des taches en attente ET en sommeil ;
`terminees` : export des terminees ; `maintenant` : datetime avec fuseau ;
`projets` : racines choisies ; `cible` : uuid du bout de chaine ; `essai` :
{uuid: jours} (duree « et si », en jours calendaires) ; `visibles` : ensemble
d'uuid du contexte (None = toutes) ; `tags_qui` : tags qui disent qui agit.

Durees, en jours calendaires :
- mon travail : estTime / 6 h par jour ouvre, x 7/5 ;
- +external : estTime est deja un delai calendaire ;
- sans estTime : 0, et la tache est comptee « sans duree ».

Au plus tot : tout demarre `maintenant`, une tache commence quand toutes ses
dependances sont finies. Une dependance absente de l'export est terminee. Une
tache +fixed ne commence pas avant son `scheduled`. Le calcul porte sur TOUTES les taches ; le
perimetre (projets, contexte) ne filtre que ce qu'on montre. +goal : ignoree.

Taskwarrior est entierement simule : aucune base n'est touchee.
"""

import json
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import main_fastapi
import vue_ensemble
from fastapi_models import CommandResult

# Midi : la date locale est la meme dans tous les fuseaux d'Europe.
MAINTENANT = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)
QUI = ("fournisseur", "serviceMethode", "serviceAchat", "equipeCPQ", "kevin",
       "serviceQualite")


def u(n):
    return "%08d-0000-4000-8000-000000000000" % n


def dans(jours):
    return (MAINTENANT + timedelta(days=jours)).strftime("%Y%m%dT%H%M%SZ")


def jour(jours):
    return (MAINTENANT + timedelta(days=jours)).strftime("%Y-%m-%d")


def t(n, est=None, dep=(), projet="NPD.US", tags=("pro",), **champs):
    base = {"uuid": u(n), "id": n, "description": "Tache %d" % n, "status": "pending",
            "project": projet, "tags": list(tags), "depends": [u(d) for d in dep]}
    if est:
        base["estTime"] = est
    base.update(champs)
    return {k: v for k, v in base.items() if v is not None}


def ext(n, est, dep=(), qui="fournisseur", **champs):
    tags = ["pro", "external"] + ([qui] if qui else [])
    return t(n, est, dep, tags=tags, **champs)


def vue(taches, terminees=(), **options):
    options.setdefault("tags_qui", QUI)
    return vue_ensemble.construire_vue(list(taches), list(terminees), MAINTENANT, **options)


def uuids(liste):
    return [x["uuid"] for x in liste]


# --- durees -------------------------------------------------------------------

@pytest.mark.parametrize("texte,minutes", [
    ("PT30M", 30), ("PT1H30M", 90), ("PT8H", 480), ("P1D", 1440), ("P21D", 30240),
    ("P1DT2H", 1560), ("P2W", 20160), ("P1M", 43200), ("P1Y", 525600), ("PT90S", 1.5),
    ("", None), (None, None), ("n'importe quoi", None), ("P", None),
])
def test_duree_minutes(texte, minutes):
    assert vue_ensemble.duree_minutes(texte) == minutes


# --- au plus tot et chaine critique ---------------------------------------------

class TestChaineCritique:
    def test_base_vide(self):
        v = vue([])
        assert v["projets"] == [] and v["critique"] == [] and v["branches"] == []
        assert v["cible"] is None and v["cibles"] == []
        assert v["en_main"] == [] and v["debloquent"] == [] and v["intenables"] == []

    def test_externe_calendaire_et_travail_a_six_heures_par_jour_ouvre(self):
        v = vue([ext(1, "P21D"), t(2, "PT30H", [1])])
        a, b = v["critique"]
        assert (a["uuid"], a["debut"], a["fin"], a["jours"]) == (u(1), 0, 21, 21)
        # 30 h = 5 jours ouvres = 7 jours calendaires
        assert (b["uuid"], b["debut"], b["fin"], b["jours"]) == (u(2), 21, 28, 7)
        assert a["date_debut"] == jour(0) and a["date_fin"] == jour(21) == b["date_debut"]
        assert v["cible"]["uuid"] == u(2) and v["cible"]["fin"] == 28
        assert v["cible"]["date_fin"] == jour(28)

    def test_la_branche_la_plus_longue_est_critique_et_l_autre_a_une_marge(self):
        v = vue([ext(1, "P21D"), ext(2, "P7D"), t(3, "PT6H", [2]), t(4, "PT30H", [1, 3])])
        assert uuids(v["critique"]) == [u(1), u(4)]
        assert len(v["branches"]) == 1
        b = v["branches"][0]
        assert uuids(b["etapes"]) == [u(2), u(3)]
        assert b["marge"] == pytest.approx(21 - 8.4) and b["vers"] == u(4)

    def test_branches_triees_par_marge_croissante_sans_tache_repetee(self):
        # 1 et 2 partagent l'amont 5 : il n'apparait que dans la branche la plus tendue.
        v = vue([ext(5, "P2D"), ext(1, "P3D", [5]), ext(2, "P8D", [5]), ext(3, "P20D"),
                 t(4, "PT30H", [1, 2, 3])])
        assert uuids(v["critique"]) == [u(3), u(4)]
        assert [uuids(b["etapes"]) for b in v["branches"]] == [[u(5), u(2)], [u(1)]]
        assert [b["marge"] for b in v["branches"]] == [10, 15]

    def test_dependance_absente_de_l_export_est_terminee(self):
        v = vue([t(1, "PT30H", [77])])
        assert v["critique"][0]["debut"] == 0
        assert v["non_ordonnees"] == 0

    def test_une_dependance_en_sommeil_compte(self):
        v = vue([ext(1, "P10D", status="waiting"), t(2, "PT30H", [1])])
        assert uuids(v["critique"]) == [u(1), u(2)]

    def test_depends_en_chaine_taskwarrior_2(self):
        a, b = ext(1, "P1D"), ext(2, "P2D")
        v = vue([a, b, dict(t(3, "PT30H"), depends=u(1) + "," + u(2))])
        assert uuids(v["critique"]) == [u(2), u(3)]

    def test_delai_d_un_tiers_deja_lance_decompte_le_temps_passe(self):
        assert vue([ext(1, "P21D", start=dans(-5))])["critique"][0]["jours"] == 16
        assert vue([ext(1, "P2D", start=dans(-5))])["critique"][0]["jours"] == 0

    def test_sans_duree_vaut_zero_et_se_voit(self):
        v = vue([t(1), ext(2, "P3D", [1])])
        assert uuids(v["critique"]) == [u(1), u(2)]
        assert v["critique"][0]["sans_duree"] is True and v["critique"][0]["jours"] == 0
        assert v["critique"][1]["sans_duree"] is False

    def test_fixed_ne_commence_pas_avant_sa_date(self):
        v = vue([ext(1, "P2D"), t(2, "PT30H", [1], tags=["pro", "fixed"], scheduled=dans(10))])
        # La date imposee commande, pas la dependance : elle n'est pas critique.
        assert uuids(v["critique"]) == [u(2)]
        assert v["critique"][0]["debut"] == 10
        assert [b["marge"] for b in v["branches"]] == [8]

    def test_scheduled_sans_fixed_est_ignore(self):
        v = vue([t(1, "PT30H", scheduled=dans(10))])
        assert v["critique"][0]["debut"] == 0

    def test_cycle_ne_bloque_pas(self):
        v = vue([ext(1, "P1D", [2]), ext(2, "P1D", [1]), t(3, "PT30H", [2]), ext(4, "P1D")])
        assert v["non_ordonnees"] == 3
        assert v["indicateurs"]["restantes"] == 4

    def test_longue_chaine_sans_recursion(self):
        v = vue([ext(i, "P1D", [i - 1] if i > 1 else []) for i in range(1, 3001)])
        assert len(v["critique"]) == 3000

    def test_la_chaine_traverse_les_autres_projets(self):
        v = vue([ext(1, "P5D", projet="NPD.MRE"), t(2, "PT30H", [1])], projets=["NPD.US"])
        assert uuids(v["critique"]) == [u(1), u(2)]
        assert v["critique"][0]["project"] == "NPD.MRE"


class TestCible:
    BASE = [ext(1, "P5D"), ext(2, "P1D", [1]), ext(3, "P20D")]

    def test_par_defaut_la_derniere_du_perimetre(self):
        assert vue(self.BASE)["cible"]["uuid"] == u(3)

    def test_cible_choisie(self):
        v = vue(self.BASE, cible=u(2))
        assert v["cible"]["uuid"] == u(2) and uuids(v["critique"]) == [u(1), u(2)]

    def test_cible_disparue_repli_sur_le_defaut(self):
        assert vue(self.BASE, cible=u(99))["cible"]["uuid"] == u(3)

    def test_cibles_proposees_fin_decroissante_dans_le_perimetre(self):
        v = vue(self.BASE + [ext(4, "P30D", projet="Autre")], projets=["NPD"])
        assert uuids(v["cibles"]) == [u(3), u(2), u(1)]
        assert v["cibles"][0]["date_fin"] == jour(20)

    def test_echeance_de_la_cible(self):
        v = vue([ext(1, "P5D", due=dans(3))])
        assert v["cible"]["due"] == jour(3)
        assert vue([ext(1, "P5D")])["cible"]["due"] is None


class TestEtSi:
    def test_raccourcir_change_la_fin_et_la_chaine(self):
        base = [ext(1, "P21D"), ext(2, "P7D"), t(3, "PT30H", [1, 2])]
        assert vue(base)["cible"]["fin"] == 28
        v = vue(base, essai={u(1): 3})
        assert v["cible"]["fin"] == 14
        assert uuids(v["critique"]) == [u(2), u(3)]

    def test_l_essai_est_signale_sur_l_etape(self):
        v = vue([ext(1, "P21D")], essai={u(1): 3})
        assert v["critique"][0]["essai"] is True and v["critique"][0]["jours"] == 3
        assert vue([ext(1, "P21D")])["critique"][0]["essai"] is False


# --- qui ------------------------------------------------------------------------

@pytest.mark.parametrize("tags,genre,qui", [
    (["pro"], "moi", "Moi"),
    (["pro", "serviceBE"], "moi", "Moi"),
    (["external", "fournisseur"], "fournisseur", "Fournisseur"),
    (["external", "serviceMethode", "support"], "interne", "Méthodes"),
    (["external", "serviceQualite"], "interne", "Service Qualite"),
    (["external", "equipeCPQ"], "interne", "Équipe CPQ"),
    (["external", "kevin"], "interne", "Kevin"),
    (["external", "sourcing"], "inconnu", "À préciser"),
])
def test_porteur(tags, genre, qui):
    e = vue([t(1, "P1D", tags=tags)])["critique"][0]
    assert (e["genre"], e["qui"]) == (genre, qui)


class TestEnMain:
    def test_externes_pretes_et_taches_commencees(self):
        v = vue([ext(1, "P3D"), ext(2, "P3D", [1]), t(3, "PT1H"),
                 t(4, "PT1H", start=dans(-1)), ext(5, "P1D", status="waiting")])
        assert set(uuids(v["en_main"])) == {u(1), u(4)}
        par = {x["uuid"]: x for x in v["en_main"]}
        assert par[u(4)]["commencee"] is True and par[u(1)]["commencee"] is False

    def test_critiques_d_abord_puis_les_plus_longues(self):
        v = vue([ext(1, "P2D"), ext(2, "P9D"), ext(3, "P5D"), ext(4, "P30D", [1])])
        assert uuids(v["en_main"]) == [u(1), u(2), u(3)]
        assert [x["critique"] for x in v["en_main"]] == [True, False, False]

    def test_limitee_au_perimetre(self):
        v = vue([ext(1, "P3D"), ext(2, "P3D", projet="Autre")], projets=["NPD"])
        assert uuids(v["en_main"]) == [u(1)]


class TestDebloquent:
    def test_mes_taches_pretes_par_nombre_de_taches_derriere(self):
        v = vue([t(1, "PT1H"), t(2, "PT1H", [1]), t(3, "PT1H", [2]),
                 t(4, "PT30M"), t(5, "PT1H", [4]), t(6, "PT1H"), ext(7, "P1D"), t(8, "PT1H", [7])])
        assert [(x["uuid"], x["nombre"], x["minutes"]) for x in v["debloquent"]] == [
            (u(1), 2, 60), (u(4), 1, 30)]

    def test_un_descendant_commun_compte_une_fois(self):
        v = vue([t(1, "PT1H"), t(2, None, [1]), t(3, None, [1]), t(4, None, [2, 3])])
        assert v["debloquent"][0]["nombre"] == 3

    def test_huit_au_plus(self):
        taches = [x for i in range(1, 21) for x in (t(i, "PT1H"), t(100 + i, None, [i]))]
        assert len(vue(taches)["debloquent"]) == 8


# --- projets ----------------------------------------------------------------------

class TestProjets:
    TACHES = [
        t(1, "PT6H", projet="NPD.US.Proto"), t(2, None, projet="npd.us.achats"),
        t(3, "PT2H", projet="NPD.MRE", due=dans(-3)), ext(4, "P40D", projet="NPD.MRE"),
        t(5, "PT1H", projet="NPD"), t(6, "PT1H", projet="Autre"), t(7, "PT1H", projet=None),
    ]
    TERMINEES = [t(20, projet="NPD.US"), t(21, projet="NPD.US.Vieux"), t(22, projet="Autre"),
                 t(23, projet="Fini")]

    def lignes(self, **options):
        return {p["nom"]: p for p in vue(self.TACHES, self.TERMINEES, **options)["projets"]}

    def test_sans_choix_les_projets_de_premier_niveau(self):
        l = self.lignes()
        # Un projet entierement termine n'a plus de reste a faire : pas de ligne.
        assert set(l) == {"NPD", "Autre", ""}
        assert (l["NPD"]["restantes"], l["NPD"]["faites"]) == (5, 2)

    def test_un_projet_choisi_montre_ses_sous_projets_et_ce_qui_est_dessus(self):
        l = self.lignes(projets=["NPD"])
        assert set(l) == {"NPD.US", "NPD.MRE", "NPD"}
        assert (l["NPD.US"]["restantes"], l["NPD.US"]["faites"]) == (2, 2)
        assert l["NPD"]["restantes"] == 1 and l["NPD"]["direct"] is True
        assert l["NPD.US"]["direct"] is False

    def test_plusieurs_projets_choisis_une_ligne_chacun(self):
        l = self.lignes(projets=["NPD.US", "NPD.MRE"])
        assert set(l) == {"NPD.US", "NPD.MRE"}

    def test_frontiere_de_point(self):
        v = vue([t(1, projet="NPD.US"), t(2, projet="NPD.USINE")], projets=["NPD.US"])
        assert v["indicateurs"]["restantes"] == 1

    def test_heures_sans_duree_depassees_et_fin(self):
        l = self.lignes(projets=["NPD"])
        assert l["NPD.US"]["heures"] == 6 and l["NPD.US"]["sans_duree"] == 1
        # Le delai d'un tiers n'est pas mon travail.
        assert l["NPD.MRE"]["heures"] == 2 and l["NPD.MRE"]["depassees"] == 1
        assert l["NPD.MRE"]["date_fin"] == jour(40)

    def test_tri_par_reste_decroissant(self):
        noms = [p["nom"] for p in vue(self.TACHES, self.TERMINEES, projets=["NPD.MRE", "NPD.US", "NPD"])["projets"]]
        assert noms[0] == "NPD"

    def test_goal_ignoree_partout(self):
        but = t(9, "PT9H", tags=["pro", "goal"], due=dans(-1))
        v = vue([t(1, "PT1H"), but], [t(30, tags=["goal"])])
        assert v["indicateurs"]["restantes"] == 1 and v["indicateurs"]["faites"] == 0
        assert v["indicateurs"]["heures"] == 1 and v["indicateurs"]["depassees"] == 0

    def test_shopping_n_est_pas_sans_duree(self):
        v = vue([t(1, tags=["perso", "shopping"])])
        assert v["indicateurs"]["sans_duree"] == 0

    def test_contexte_filtre_l_affichage_pas_le_calcul(self):
        v = vue([ext(1, "P5D"), t(2, "PT30H", [1])], visibles={u(2)})
        assert v["indicateurs"]["restantes"] == 1
        assert v["critique"][-1]["debut"] == 5
        assert v["en_main"] == []


class TestIndicateurs:
    def test_echeances(self):
        v = vue([t(1, "PT1H", due=dans(-2)), t(2, "PT1H", due=dans(0)), t(3, "PT1H", due=dans(9)),
                 t(4, "PT1H")])
        i = v["indicateurs"]
        # Echeance aujourd'hui : pas encore depassee.
        assert (i["datees"], i["depassees"], i["intenables"]) == (3, 1, 0)

    def test_echeance_future_plus_tot_que_la_fin_possible(self):
        v = vue([ext(1, "P10D"), t(2, "PT30H", [1], due=dans(12))])
        assert v["indicateurs"]["intenables"] == 1
        x = v["intenables"][0]
        assert (x["uuid"], x["date_voulue"], x["date_possible"], x["retard"]) == (
            u(2), jour(12), jour(17), 5)

    def test_rendez_vous_fixe_avant_que_tout_soit_pret(self):
        v = vue([ext(1, "P10D"), t(2, "PT1H", [1], tags=["fixed"], scheduled=dans(4))])
        x = v["intenables"][0]
        assert (x["uuid"], x["date_voulue"], x["date_possible"], x["retard"]) == (
            u(2), jour(4), jour(10), 6)

    def test_deja_depassee_n_est_pas_comptee_intenable(self):
        assert vue([ext(1, "P10D", due=dans(-1))])["intenables"] == []

    def test_triees_par_date_voulue(self):
        v = vue([ext(1, "P10D", due=dans(5)), ext(2, "P10D", due=dans(2))])
        assert uuids(v["intenables"]) == [u(2), u(1)]


# --- route ------------------------------------------------------------------------

def ok(taches):
    return CommandResult(success=True, stdout=json.dumps(taches), stderr="", returncode=0)


class TestRoute:
    EN_ATTENTE = [ext(1, "P21D"), t(2, "PT30H", [1])]

    def appeler(self, url, contexte=None, echec=False):
        self.commandes = []

        def faux(cmd):
            self.commandes.append(cmd)
            if echec:
                return CommandResult(success=False, stdout="", stderr="panne", returncode=1)
            if "status:completed" in cmd:
                return ok([t(20)])
            return ok(contexte if contexte is not None and "+pro" in cmd else self.EN_ATTENTE)

        with patch.object(main_fastapi, "run_task_command", side_effect=faux), \
                patch.object(main_fastapi, "get_context_filters", return_value={"pro": "+pro"}):
            return TestClient(main_fastapi.app).get(url)

    def test_lecture_seule_et_taches_en_sommeil_comprises(self):
        r = self.appeler("/api/vue-ensemble")
        assert r.status_code == 200
        assert r.json()["cible"]["fin"] == pytest.approx(28, abs=0.01)
        assert r.json()["indicateurs"]["faites"] == 1
        assert self.commandes and all(c.endswith(" export") for c in self.commandes)
        assert any("status:waiting" in c and "status:pending" in c for c in self.commandes)

    def test_lectures_sans_heritage_d_urgence(self):
        # Mesure : 4,6 s avec, 1,0 s sans, sur 489 taches. L'ecran ne lit pas l'urgence.
        self.appeler("/api/vue-ensemble?context=pro")
        assert len(self.commandes) == 3
        assert all("rc.urgency.inherit=off" in c and "rc.gc=off" in c for c in self.commandes)

    def test_projets_repetes_cible_et_essai(self):
        r = self.appeler("/api/vue-ensemble?projet=NPD.US&projet=NPD.MRE&cible=%s&essai=%s:3.5"
                         % (u(1), u(1)))
        assert r.json()["cible"]["uuid"] == u(1)
        assert r.json()["cible"]["fin"] == 3.5
        assert [p["nom"] for p in r.json()["projets"]] == ["NPD.US"]

    @pytest.mark.parametrize("essai", ["abc", u(1), u(1) + ":x", u(1) + ":-1", u(1) + ":nan",
                                       u(1) + ":99999"])
    def test_essai_invalide(self, essai):
        assert self.appeler("/api/vue-ensemble?essai=" + essai).status_code == 400

    def test_contexte_actif_filtre_l_affichage(self):
        r = self.appeler("/api/vue-ensemble?context=pro", contexte=[self.EN_ATTENTE[1]])
        assert r.json()["indicateurs"]["restantes"] == 1
        assert r.json()["cible"]["fin"] == pytest.approx(28, abs=0.01)
        assert all("(+pro)" in c for c in self.commandes if "status:completed" in c)

    def test_contexte_inconnu_ignore(self):
        assert self.appeler("/api/vue-ensemble?context=xyz").json()["indicateurs"]["restantes"] == 2

    def test_aucun_parametre_n_atteint_le_shell(self):
        self.appeler('/api/vue-ensemble?projet=%22%26calc&cible=%22%26calc&context=%22%26calc')
        assert self.commandes and not any("calc" in c for c in self.commandes)

    def test_taskwarrior_en_echec(self):
        assert self.appeler("/api/vue-ensemble", echec=True).status_code == 502

    def test_les_porteurs_viennent_de_la_doc_des_tags(self):
        tags = main_fastapi.tags_qui()
        assert {"fournisseur", "serviceAchat", "equipeCPQ", "kevin"} <= set(tags)
        assert not {"external", "delegation", "monitoring", "habit", "jde"} & set(tags)
