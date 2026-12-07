package nl.svgbml.investeringstracker

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive

/** Het volgende aangekondigde dividend; eur is null zonder bedragen. */
@Serializable
data class Dividend(val tk: String, val dag: String, val dagen: Int? = null, val eur: Double? = null)

/** Het antwoord van GET /api/kort, alleen de velden die de widgets gebruiken. */
@Serializable
data class Kort(
    val gemeten: String? = null,
    val waarde: Double? = null,
    val rekening: Double? = null,
    val vandaag: Double? = null,
    val vandaagPct: Double? = null,
    val weekPct: Double? = null,
    val bewegers: List<JsonArray> = emptyList(),
    val reeks: List<Double> = emptyList(),
    val div: Dividend? = null,
) {
    /** De bewegers als ticker en fractie, op grootte van de beweging (zoals de Worker ze stuurt). */
    val lijst: List<Beweger>
        get() = bewegers.mapNotNull { a ->
            val tk = a.getOrNull(0)?.jsonPrimitive?.content ?: return@mapNotNull null
            val v = a.getOrNull(1)?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null
            Beweger(tk, v)
        }

    /** De 3 grootste stijgers, hoogste eerst. */
    val stijgers: List<Beweger> get() = lijst.filter { it.pct > 0 }.sortedByDescending { it.pct }.take(3)

    /** De 3 grootste dalers, grootste daling eerst. */
    val dalers: List<Beweger> get() = lijst.filter { it.pct < 0 }.sortedBy { it.pct }.take(3)

    val metBedragen: Boolean get() = waarde != null

    companion object {
        private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; isLenient = true }

        fun lees(tekst: String): Kort = json.decodeFromString(serializer(), tekst)
    }
}

data class Beweger(val tk: String, val pct: Double)
