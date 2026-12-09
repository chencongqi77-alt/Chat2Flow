package org.javacam.reading;

import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;

/** Extractive retrieval on physical pages. Excerpts always come from the worker's page text. */
final class PageEvidence {
    record Page(int page,String text) {}
    record Section(String title,int start,int end) {}
    record Index(String documentVersion,String parserVersion,List<Page> pages,List<Section> sections) {}
    record Excerpt(int page,String section,String text) {}
    private record Match(Excerpt excerpt,int score) {}
    private record Query(List<Pattern> terms,List<Pattern> phrases) {}
    private record Score(int distinct,int repeated,int phrases) {
        // Keep keyword coverage dominant, then rank coherent phrases and repeated mentions.
        int rank() { return distinct*10000 + phrases*100 + repeated; }
    }
    private static final Set<String> STOP = Set.of(("a an and or as at be by can could did do does for from how in into is it " +
            "of on that the their this to was were what when where which who why with would you your are has have " +
            "please paper survey explain introduction describe according article about author authors " +
            "using tell me say says said study these many").split(" +"));
    private static final Pattern TOKENS = Pattern.compile("\\p{IsHan}+|[a-z0-9]+");
    private static final Pattern CHINESE_QUESTION = Pattern.compile("为什么|请问|请介绍|请说明|请解释|什么|如何|怎么|为何|是否|这篇|本文|论文|有哪些|哪些|作者|[的了吗呢和与及是在]");
    private static final int WINDOW = 360;
    private static final int STEP = 240;

    private static String fold(String text) {
        return Normalizer.normalize(text,Normalizer.Form.NFKC).toLowerCase(Locale.ROOT);
    }

    private static Query keywords(String question) {
        var terms = new LinkedHashMap<String,Pattern>();
        var phrases = new LinkedHashMap<String,Pattern>();
        var words = TOKENS.matcher(CHINESE_QUESTION.matcher(fold(question)).replaceAll(" "));
        String previous = null;
        while (words.find() && terms.size()<30) {
            String word = words.group();
            if (Character.UnicodeScript.of(word.codePointAt(0)) == Character.UnicodeScript.HAN) {
                int[] chars = word.codePoints().toArray();
                for (int i=0; i+1<chars.length && terms.size()<30; i++) {
                    String pair = new String(chars,i,2);
                    terms.putIfAbsent(pair,Pattern.compile(Pattern.quote(pair)));
                }
                if (chars.length>2) phrases.put(word,Pattern.compile(Pattern.quote(word)));
                previous = null;
            } else if (word.length() >= 2 && !STOP.contains(word)) {
                terms.putIfAbsent(word,Pattern.compile("(?<![a-z0-9])"+Pattern.quote(word)+"(?![a-z0-9])"));
                if (previous != null) {
                    String phrase = previous + " " + word;
                    phrases.putIfAbsent(phrase,Pattern.compile("(?<![a-z0-9])"+Pattern.quote(previous)
                            +"[\\s-]+"+Pattern.quote(word)+"(?![a-z0-9])"));
                }
                previous = word;
            } else previous = null;
        }
        return new Query(List.copyOf(terms.values()),List.copyOf(phrases.values()));
    }

    private static Score score(String text, Query query) {
        String normalized = fold(text);
        int distinct=0, repeated=0, phrases=0;
        for (var term : query.terms()) {
            var matches = term.matcher(normalized);
            if (matches.find()) {
                distinct++;
                for (int i=0; i<2 && matches.find(); i++) repeated++;
            }
        }
        for (var phrase : query.phrases()) if (phrase.matcher(normalized).find()) phrases++;
        return new Score(distinct,repeated,phrases);
    }

    private static boolean latinWord(char ch) {
        return ch<128 && (Character.isLetterOrDigit(ch) || ch=='_');
    }

    private static boolean sentenceEnd(String text,int i) {
        char ch = text.charAt(i);
        return "。！？".indexOf(ch)>=0 || (".!?".indexOf(ch)>=0 &&
                (i+1==text.length() || Character.isWhitespace(text.charAt(i+1))));
    }

    private static String passage(String text,int offset) {
        int start=offset, end=Math.min(text.length(),offset+WINDOW);
        if (start>0) {
            // Prefer a nearby sentence start, otherwise skip the fragment of the word on the left.
            while (start<end && latinWord(text.charAt(start-1)) && latinWord(text.charAt(start))) start++;
            for (int i=offset-1; i>=Math.max(0,offset-64); i--)
                if (sentenceEnd(text,i)) { start=i+1; break; }
            if (start<end && Character.isLowSurrogate(text.charAt(start))) start++;
        }
        if (end<text.length()) {
            while (end>start && latinWord(text.charAt(end-1)) && latinWord(text.charAt(end))) end--;
            for (int i=end-1; i>=Math.max(start,end-64); i--)
                if (sentenceEnd(text,i)) { end=i+1; break; }
            if (end>start && Character.isHighSurrogate(text.charAt(end-1))) end--;
        }
        return text.substring(start,end).strip();
    }

    private static List<Section> leafSections(Index index,int page) {
        var covers = index.sections().stream().filter(s -> s.start()<=page && page<=s.end()).toList();
        return covers.stream().filter(parent -> covers.stream().noneMatch(child ->
                parent.start()<=child.start() && parent.end()>=child.end() &&
                (parent.start()!=child.start() || parent.end()!=child.end()))).toList();
    }

    static List<Excerpt> find(Index index,String question) {
        var query = keywords(question);
        if (query.terms().isEmpty()) return List.of();
        int threshold = Math.min(2,query.terms().size());
        var matches = new ArrayList<Match>();
        for (var page : index.pages()) {
            int best=0;
            String excerpt="";
            for (int offset=0; offset<page.text().length(); offset+=STEP) {
                String text = passage(page.text(),offset);
                var relevance = score(text,query);
                if (relevance.distinct()>=threshold && relevance.rank()>best) {
                    best=relevance.rank();
                    excerpt=text;
                }
                if (offset+WINDOW>=page.text().length()) break;
            }
            if (best==0) continue;
            var sections = leafSections(index,page.page());
            int titleBonus = sections.stream().map(s -> score(s.title(),query))
                    .mapToInt(s -> s.distinct()*5 + s.phrases()*200).max().orElse(0);
            // Page ranges alone cannot identify the exact section on a shared boundary page.
            String section = sections.size()==1 ? sections.getFirst().title() : "";
            matches.add(new Match(new Excerpt(page.page(),section,excerpt),best+titleBonus));
        }
        return matches.stream().sorted(Comparator.comparingInt(Match::score).reversed()
                .thenComparingInt(m -> m.excerpt().page())).limit(3).map(Match::excerpt).toList();
    }
    private PageEvidence() {}
}
