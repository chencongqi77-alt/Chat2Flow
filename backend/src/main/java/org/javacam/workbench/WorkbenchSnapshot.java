package org.javacam.workbench;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import tools.jackson.databind.ObjectMapper;

record WorkbenchSnapshot(String title, List<PersonalWorkbenchMap.Topic> topics, List<PersonalWorkbenchMap.Paper> papers,
                            String description, String instructions, Integer attachmentCount,
                            Map<String, List<String>> sourceTopics, PersonalWorkbenchClassifier.Guide guide) {
    static WorkbenchSnapshot read(ObjectMapper json, PersonalWorkbenchMapper.Stored row) {
        return json.readValue(row.mapData(), WorkbenchSnapshot.class);
    }

    boolean semanticDirectory() {
        return sourceTopics() != null || !topics().isEmpty() &&
                topics().stream().allMatch(topic -> topic.id().startsWith("semantic-"));
    }

    Map<String, List<String>> hints() {
        if (sourceTopics() != null) return sourceTopics();
        var labels = new HashMap<String,String>();
        for (var topic : topics()) {
            labels.put(topic.id(), topic.nameZh());
            for (var child : topic.children()) labels.put(child.id(), child.nameZh());
        }
        var hints = new HashMap<String,List<String>>();
        for (var paper : papers()) {
            var names = paper.topics().stream().map(labels::get).filter(Objects::nonNull)
                    .filter(name -> !name.matches("(?i)^(?:unknown.*|未分组|未分类|综述条目|更多主题|年份未注明)$"))
                    .map(name -> PersonalWorkbenchMap.shortText(name, 140)).distinct().limit(8).toList();
            hints.put(paper.id(), names);
        }
        return hints;
    }
}
