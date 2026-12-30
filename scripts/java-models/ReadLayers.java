package linghue;

import java.lang.reflect.Field;
import java.nio.file.*;
import java.util.*;
import com.google.gson.Gson;
import org.joml.Vector3f;

/** Local 1.21.4 client adapter. Reads the baked model layer registry without starting a game. */
public class ReadLayers {
    static Object field(Object o, String name) throws Exception {
        Field f = o.getClass().getDeclaredField(name);
        f.setAccessible(true);
        return f.get(o);
    }

    static Object call(Object o, String method) throws Exception {
        return o.getClass().getMethod(method).invoke(o);
    }

    record Part(float[] pose, List<float[]> faces) {}

    @SuppressWarnings("unchecked")
    static void visit(Map<String,Part> out, String path, Object part) throws Exception {
        var faces = new ArrayList<float[]>();
        for (Object cube : (List<?>)field(part, "m")) {
            for (Object face : (Object[])field(cube, "a")) {
                float[] vertices = new float[20];
                int i = 0;
                for (Object vertex : (Object[])call(face, "a")) {
                    Vector3f p = (Vector3f)call(vertex, "a");
                    vertices[i++] = p.x;
                    vertices[i++] = p.y;
                    vertices[i++] = p.z;
                    vertices[i++] = (float)call(vertex, "b");
                    vertices[i++] = (float)call(vertex, "c");
                }
                boolean valid = true;
                for(float value : vertices) valid &= Float.isFinite(value);
                if (valid) faces.add(vertices);
            }
        }
        float[] pose = new float[9];
        for(int i=0; i<9; ++i) pose[i] = (float)field(part, "bcdefghij".substring(i,i+1));
        out.put(path, new Part(pose, faces));
        for (var entry : ((Map<String,Object>)field(part, "n")).entrySet()) {
            visit(out, path + "/" + entry.getKey(), entry.getValue());
        }
    }

    public static void main(String[] args) throws Exception {
        var err = System.err;
        var out = System.out;
        try { read(args); } catch(Throwable e) { e.printStackTrace(err); System.exit(1); }
        out.println(Files.size(Path.of(args[0])));
    }
    static void read(String[] args) throws Exception {
        var layers = new TreeMap<String,Map<String,Part>>();
        Class.forName("ab").getMethod("a").invoke(null);
        Class.forName("akx").getMethod("a").invoke(null);
        var registry = (Map<?,?>)Class.forName("gfb").getMethod("a").invoke(null);
        for (var entry : registry.entrySet()) {
            var parts = new LinkedHashMap<String,Part>();
            visit(parts, "", call(entry.getValue(), "a"));
            if(parts.values().stream().anyMatch(p -> !p.faces.isEmpty()))
                layers.put(entry.getKey().toString(), parts);
        }
        System.out.println("Layers: " + layers.size());
        Files.writeString(Path.of(args[0]), new Gson().toJson(layers));
    }
}
