package org.javacam.catalog;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.zip.GZIPInputStream;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

@Service
class CitationImport implements SmartInitializingSingleton {
    private final CitationMapper mapper;
    private final ObjectMapper json;

    CitationImport(CitationMapper mapper, ObjectMapper json) {
        this.mapper = mapper;
        this.json = json;
    }

    @Override
    @Transactional
    public void afterSingletonsInstantiated() {
        var resource = new ClassPathResource("bibliography/public-citations.jsonl.gz");
        try {
            var bytes = resource.getContentAsByteArray();
            var hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
            if (hash.equals(mapper.lockSnapshot())) return;
            while (mapper.clearEdges() == 5000) { /* bounded delete statements */ }
            while (mapper.clearWorks() == 5000) { /* bounded delete statements */ }
            try (var input = new BufferedReader(new InputStreamReader(
                    new GZIPInputStream(new ByteArrayInputStream(bytes)), StandardCharsets.UTF_8))) {
                var batch = new ArrayList<CitationMapper.Work>(512);
                String line;
                while ((line = input.readLine()) != null) {
                    batch.add(json.readValue(line, CitationMapper.Work.class));
                    if (batch.size() == 512) flush(batch);
                }
                if (!batch.isEmpty()) flush(batch);
            }
            mapper.finish(hash);
        } catch (IOException | java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException("无法载入馆藏引用数据", e);
        }
    }

    private void flush(ArrayList<CitationMapper.Work> batch) {
        mapper.saveWorks(batch);
        var linked = batch.stream().filter(work -> work.url() != null).toList();
        if (!linked.isEmpty()) mapper.saveSources(linked);
        mapper.saveEdges(batch);
        batch.clear();
    }
}
