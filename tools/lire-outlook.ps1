# Lit l'agenda principal d'Outlook classique et l'ecrit en JSON (UTF-8). LECTURE SEULE.
#
# Recopie ce qu'Outlook dit, sans filtrer : les regles vivent dans agendas.py, ou
# elles se testent sans Outlook. N'ouvre jamais Outlook : ferme, il sort en code 3.
#
# Pieges : Restrict() attend le format de date court de la MACHINE (sinon zero
# element, sans erreur) ; GlobalAppointmentID est commun a toute une serie, d'ou
# `origine`, le jour ou l'occurrence etait prevue avant tout deplacement.
param(
    [Parameter(Mandatory = $true)][string]$Sortie,
    [int]$JoursAvant = 14,
    [int]$JoursApres = 180
)
$ErrorActionPreference = 'Stop'
try {
    $outlook = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
} catch {
    [Console]::Error.WriteLine('Outlook classique est ferme.')
    exit 3
}

$items = $outlook.GetNamespace('MAPI').GetDefaultFolder(9).Items   # 9 = olFolderCalendar
$items.Sort('[Start]')                    # obligatoire avec IncludeRecurrences
$items.IncludeRecurrences = $true
$debut = (Get-Date).Date.AddDays(-$JoursAvant)
$fin = (Get-Date).Date.AddDays($JoursApres)
$selection = $items.Restrict("[End] > '" + $debut.ToString('g') + "' AND [Start] < '" + $fin.ToString('g') + "'")

$utc = "yyyyMMdd'T'HHmmss'Z'"
$origines = @{}                           # serie -> { debut actuel -> jour d'origine }
$evenements = New-Object System.Collections.ArrayList
$erreurs = 0
foreach ($i in $selection) {
    try {
        $id = $i.GlobalAppointmentID
        $origine = $null
        if ($i.IsRecurring) {
            if ($i.RecurrenceState -eq 3) {        # 3 = olApptException
                if (-not $origines.ContainsKey($id)) {
                    $table = @{}
                    foreach ($e in $i.GetRecurrencePattern().Exceptions) {
                        if (-not $e.Deleted) {
                            $table[$e.AppointmentItem.Start.ToString('s')] = $e.OriginalDate.ToString('yyyyMMdd')
                        }
                    }
                    $origines[$id] = $table
                }
                $origine = $origines[$id][$i.Start.ToString('s')]
            } else {
                $origine = $i.Start.ToString('yyyyMMdd')
            }
        }
        [void]$evenements.Add([PSCustomObject]@{
            id             = $id
            recurrent      = [bool]$i.IsRecurring
            origine        = $origine
            sujet          = $i.Subject
            debut          = $i.StartUTC.ToString($utc)
            fin            = $i.EndUTC.ToString($utc)
            journeeEntiere = [bool]$i.AllDayEvent
            occupation     = [int]$i.BusyStatus       # 0 libre, 1 provisoire, 2 occupe, 3 absent
            reponse        = [int]$i.ResponseStatus   # 4 = refusee
            reunion        = [int]$i.MeetingStatus    # 5 et 7 = annulee
            blocTw         = ($null -ne $i.UserProperties.Find('WtmUuid'))
        })
    } catch { $erreurs++ }
}

$json = ConvertTo-Json -Depth 4 -InputObject ([PSCustomObject]@{
    debut = $debut.ToUniversalTime().ToString($utc)
    fin = $fin.ToUniversalTime().ToString($utc)
    erreurs = $erreurs
    evenements = $evenements.ToArray()
})
[IO.File]::WriteAllText($Sortie, $json, (New-Object Text.UTF8Encoding $false))
