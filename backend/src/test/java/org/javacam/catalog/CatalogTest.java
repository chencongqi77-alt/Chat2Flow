package org.javacam.catalog;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class CatalogTest {
    @Test void directTagWinsWhenBothChildAndAncestorAreAssigned() {
        var parent = new CatalogMapper.StoredTopic("parent", null, "Parent","父","01",0);
        var child = new CatalogMapper.StoredTopic("child","parent","Child","子","1.1",1);
        var paper = new CatalogSource.Paper("paper","Title",2025,"","",List.of("child","parent"));
        var result = CatalogImport.memberships(paper,Map.of("parent",parent,"child",child));
        assertEquals(2,result.size());
        assertTrue(result.contains(new CatalogMapper.Membership("parent","paper",true,1)));
        assertThrows(IllegalArgumentException.class, () -> CatalogImport.memberships(paper,Map.of()));
    }

    @Test void invalidMvcParametersAreRejectedBeforeQuery() throws Exception {
        var mvc = MockMvcBuilders.standaloneSetup(new CatalogController(new CatalogService(null,null,null),null,null,null)).build();
        mvc.perform(get("/api/surveys").param("size","101")).andExpect(status().isBadRequest());
        mvc.perform(get("/api/surveys").param("year","unknown")).andExpect(status().isBadRequest());
        mvc.perform(get("/api/surveys").param("sort","anything")).andExpect(status().isBadRequest());
    }
}
