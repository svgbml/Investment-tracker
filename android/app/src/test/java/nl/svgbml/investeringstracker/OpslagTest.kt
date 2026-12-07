package nl.svgbml.investeringstracker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OpslagTest {
    @Test fun alleenHttps() {
        assertEquals("https://tracker.voorbeeld.workers.dev", Opslag.workerAdres("https://tracker.voorbeeld.workers.dev/"))
        assertEquals("https://w.example:8443", Opslag.workerAdres("https://w.example:8443/pad?x=1"))
        assertNull(Opslag.workerAdres("http://w.example"))
        assertNull(Opslag.workerAdres("https://iemand@w.example"))
        assertNull(Opslag.workerAdres("javascript:alert(1)"))
        assertNull(Opslag.workerAdres(null))
    }

    @Test fun code() {
        assertEquals("abcDEF0123456789_-xy", Opslag.geldigeCode(" abcDEF0123456789_-xy "))
        assertNull(Opslag.geldigeCode("kort"))
        assertNull(Opslag.geldigeCode("a".repeat(20) + "&x=1"))
    }
}
