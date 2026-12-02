package org.javacam;

import java.util.*;

/** Applies the reviewed moves to the existing memberships before adding new surveys. */
record CatalogTaxonomyMigration(Map<String,Name> topicNames, Map<String,Merge> merges,
                                Map<String,Map<String,String>> paperMoves, Map<String,String> aliases) {
    record Name(String name, String name_zh) {}
    record Merge(String target, String tag) {}

    Map<String,String> topicAliases() {
        var result = new LinkedHashMap<>(aliases);
        merges.forEach((id, merge) -> result.put(id, merge.target()));
        return Map.copyOf(result);
    }

    List<CatalogSource.Topic> taxonomy(List<CatalogSource.Topic> previous) {
        var leaves = new LinkedHashMap<String,CatalogSource.Topic>();
        for (var root : previous)
            for (var child : root.children()) leaves.put(child.id(), child);
        var topicAliases = topicAliases();
        if (!leaves.keySet().containsAll(topicAliases.keySet()))
            throw new IllegalStateException("旧分类别名包含未知分支");
        var active = new HashSet<>(leaves.keySet());
        active.removeAll(topicAliases.keySet());
        if (!active.containsAll(topicNames.keySet()) || !active.containsAll(merges.values().stream().map(Merge::target).toList()))
            throw new IllegalStateException("分类迁移包含未知的目标分支");
        previous.forEach(root -> active.add(root.id()));
        if (!active.containsAll(aliases.values())) throw new IllegalStateException("分类别名没有有效目标");

        return previous.stream().map(root -> {
            var children = new ArrayList<CatalogSource.Topic>();
            for (var leaf : root.children()) {
                if (topicAliases.containsKey(leaf.id())) continue;
                var name = topicNames.getOrDefault(leaf.id(), new Name(leaf.name(), leaf.name_zh()));
                var recommended = new LinkedHashSet<>(leaf.recommended());
                merges.forEach((oldId, merge) -> {
                    if (leaf.id().equals(merge.target())) recommended.addAll(leaves.get(oldId).recommended());
                });
                children.add(new CatalogSource.Topic(leaf.id(), name.name(), name.name_zh(),
                        Integer.parseInt(root.number()) + "." + (children.size() + 1), leaf.part(), null,
                        List.copyOf(recommended)));
            }
            return new CatalogSource.Topic(root.id(), root.name(), root.name_zh(), root.number(), root.part(),
                    List.copyOf(children), root.recommended());
        }).toList();
    }

    List<CatalogSource.Paper> papers(List<CatalogSource.Paper> previous, List<CatalogSource.Topic> taxonomy) {
        var parents = new HashMap<String,String>();
        var roots = new HashSet<String>();
        for (var root : taxonomy) {
            roots.add(root.id());
            for (var leaf : root.children()) parents.put(leaf.id(), root.id());
        }
        var unresolved = new HashMap<String,Set<String>>();
        paperMoves.forEach((leaf, moves) -> {
            if ((!parents.containsKey(leaf) && !aliases.containsKey(leaf)) || !parents.keySet().containsAll(moves.values()))
                throw new IllegalStateException("无效的论文迁移分支 " + leaf);
            unresolved.put(leaf, new HashSet<>(moves.keySet()));
        });
        var updated = previous.stream().map(paper -> {
            var topics = new LinkedHashSet<String>();
            var labels = new LinkedHashSet<>(paper.labels());
            for (String id : paper.topics()) {
                var merge = merges.get(id);
                String target = paperMoves.getOrDefault(id, Map.of()).get(paper.id());
                if (merge != null) {
                    topics.add(merge.target());
                    labels.add(merge.tag());
                } else if (target != null) {
                    topics.add(target);
                    unresolved.get(id).remove(paper.id());
                } else if (roots.contains(id) || parents.containsKey(id)) {
                    topics.add(id);
                } else {
                    throw new IllegalStateException("旧分支中的论文缺少迁移目标 " + id + " / " + paper.id());
                }
            }
            var classifiedRoots = new HashSet<String>();
            for (String id : topics)
                if (parents.containsKey(id)) classifiedRoots.add(parents.get(id));
            topics.removeIf(id -> roots.contains(id) && !classifiedRoots.contains(id));
            if (topics.isEmpty()) throw new IllegalStateException("论文没有有效分类 " + paper.id());
            return new CatalogSource.Paper(paper.id(), paper.title(), paper.year(), paper.url(), paper.pdf(),
                    List.copyOf(topics), List.copyOf(labels));
        }).toList();
        if (unresolved.values().stream().anyMatch(ids -> !ids.isEmpty()))
            throw new IllegalStateException("待迁移论文缺少原有分类 " + unresolved);
        return updated;
    }
}
