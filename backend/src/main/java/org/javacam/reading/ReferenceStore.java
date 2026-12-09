package org.javacam.reading;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
class ReferenceStore {
    private final ReferenceMapper db;

    ReferenceStore(ReferenceMapper db) { this.db = db; }

    @Transactional(isolation=Isolation.READ_COMMITTED, rollbackFor=Exception.class)
    public void publish(ReferenceService.Snapshot source, Path pack, String signature, String version,
                        List<Bibliography.Row> rows, int reported, int count) throws IOException {
        db.acquire(source.key());
        String current = db.locked(source.key());
        verifySignature(source, pack, signature);
        if (signature.equals(current)) return;
        db.clear(source.key());
        for (int i = 0; i < rows.size(); i += 40)
            db.insert(source.key(), rows.subList(i, Math.min(i + 40, rows.size())));
        verifySignature(source, pack, signature);
        db.completed(source.key(), source.paper(), source.title(), version, signature,
                source.publisher() ? "Crossref" : "Chat2Flow",
                reported != count ? "partial" : count == 0 ? "empty" : "ready", reported, count);
    }

    private void verifySignature(ReferenceService.Snapshot source, Path pack, String expected) throws IOException {
        if (!expected.equals(ReferenceService.signature(source, pack)))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "精读数据正在更新，请重新加载");
    }
}
