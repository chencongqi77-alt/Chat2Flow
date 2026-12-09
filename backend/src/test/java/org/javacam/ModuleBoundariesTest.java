package org.javacam;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashMap;
import java.util.HashSet;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class ModuleBoundariesTest {
    private static final Path ROOT = Path.of("src/main/java/org/javacam");
    private static final Pattern MAPPER_IMPORT = Pattern.compile("(?m)^import org\\.javacam\\.(\\w+)\\.\\w+Mapper(?:;|\\.)");

    private static final Pattern MODULE_REFERENCE = Pattern.compile("\\borg\\.javacam\\.(\\w+)\\.");

    @Test void packageDependenciesAreAcyclic() throws Exception {
        Map<String, Set<String>> dependencies = new HashMap<>();
        try (var paths = Files.walk(ROOT)) {
            for (var file : paths.filter(path -> path.toString().endsWith(".java")).toList()) {
                var relative = ROOT.relativize(file);
                if (relative.getNameCount() == 1) continue;
                String module = relative.getName(0).toString();
                var edges = dependencies.computeIfAbsent(module, ignored -> new HashSet<>());
                var reference = MODULE_REFERENCE.matcher(Files.readString(file));
                while (reference.find()) if (!module.equals(reference.group(1))) edges.add(reference.group(1));
            }
        }
        while (!dependencies.isEmpty()) {
            var leaves = dependencies.entrySet().stream().filter(entry -> entry.getValue().isEmpty())
                    .map(Map.Entry::getKey).toList();
            assertFalse(leaves.isEmpty(), () -> "Module cycle: " + dependencies);
            leaves.forEach(dependencies::remove);
            dependencies.values().forEach(edges -> edges.removeAll(leaves));
        }
    }

    @Test void domainModulesOwnTheirMappersAndTheRootContainsOnlyTheEntrypoint() throws Exception {
        try (var files = Files.walk(ROOT)) {
            for (var file : files.filter(path -> path.toString().endsWith(".java")).toList()) {
                var relative = ROOT.relativize(file);
                if (relative.getNameCount() == 1) {
                    assertEquals("Application.java", relative.toString());
                    continue;
                }
                String module = relative.getName(0).toString();
                String source = Files.readString(file);
                var sql = MAPPER_IMPORT.matcher(source);
                while (sql.find()) assertEquals(module, sql.group(1), file.toString());
                if (List.of("account", "catalog").contains(module)) {
                    for (var downstream : List.of("processing", "chat", "reading", "workbench"))
                        assertFalse(source.contains("import org.javacam." + downstream + "."), file.toString());
                }
            }
        }
    }
}
